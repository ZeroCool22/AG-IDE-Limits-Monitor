import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface QuotaBucket {
  bucketId: string;
  displayName: string;
  description?: string;
  window: '5h' | 'weekly' | string;
  remainingFraction: number;
  resetTime?: string;
}

export interface QuotaGroup {
  displayName: string;
  description?: string;
  buckets: QuotaBucket[];
}

export interface ModelQuotaInfo {
  label: string;
  model: string;
  remainingFraction?: number;
  resetTime?: string;
}

export interface QuotaSnapshot {
  groups: QuotaGroup[];
  summaryDescription?: string;
  tierName?: string;
  userName?: string;
  userEmail?: string;
  promptCredits?: number;
  flowCredits?: number;
  models: ModelQuotaInfo[];
  fetchedAt: number;
  hubPort: number;
}

interface HubInfo {
  pid: number;
  httpsPort: number;
  httpPort: number;
  lsVersion?: string;
  csrfToken: string;
}

const SERVICE_BASE = 'exa.language_server_pb.LanguageServerService';
const RPC_TIMEOUT_MS = 2500;

export class AntigravityClient {
  private cachedHub: HubInfo | null = null;

  private getDaemonDir(): string {
    return path.join(os.homedir(), '.gemini', 'antigravity', 'daemon');
  }

  private isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private listCandidateHubs(): HubInfo[] {
    const daemonDir = this.getDaemonDir();
    if (!fs.existsSync(daemonDir)) return [];

    const files = fs
      .readdirSync(daemonDir)
      .filter((f) => /^hub_\d+\.json$/i.test(f))
      .map((f) => {
        const fullPath = path.join(daemonDir, f);
        try {
          const stat = fs.statSync(fullPath);
          return { fullPath, mtimeMs: stat.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { fullPath: string; mtimeMs: number } => x !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const hubs: HubInfo[] = [];
    for (const file of files) {
      try {
        const raw = JSON.parse(fs.readFileSync(file.fullPath, 'utf8')) as Partial<HubInfo>;
        if (raw.httpPort && raw.csrfToken && raw.pid && this.isPidAlive(raw.pid)) {
          hubs.push({
            pid: raw.pid,
            httpPort: raw.httpPort,
            httpsPort: raw.httpsPort ?? raw.httpPort,
            lsVersion: raw.lsVersion,
            csrfToken: raw.csrfToken,
          });
        }
      } catch {
        // Ignore malformed or locked hub files
      }
    }
    return hubs;
  }

  private async callRpc<T>(hub: HubInfo, method: string): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
    try {
      const res = await fetch(`http://127.0.0.1:${hub.httpPort}/${SERVICE_BASE}/${method}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': hub.csrfToken,
        },
        body: '{}',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`RPC ${method} failed with HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveActiveHub(): Promise<HubInfo> {
    if (this.cachedHub && this.isPidAlive(this.cachedHub.pid)) {
      return this.cachedHub;
    }
    const candidates = this.listCandidateHubs();
    for (const hub of candidates) {
      try {
        await this.callRpc(hub, 'RetrieveUserQuotaSummary');
        this.cachedHub = hub;
        return hub;
      } catch {
        // Try next candidate
      }
    }
    throw new Error(
      'No active Antigravity hub found in ~/.gemini/antigravity/daemon. Make sure Antigravity IDE is running.'
    );
  }

  public async fetchQuota(): Promise<QuotaSnapshot> {
    let hub = await this.resolveActiveHub();
    let quotaRes: {
      response?: {
        groups?: QuotaGroup[];
        description?: string;
      };
    };

    try {
      quotaRes = await this.callRpc(hub, 'RetrieveUserQuotaSummary');
    } catch {
      this.cachedHub = null;
      hub = await this.resolveActiveHub();
      quotaRes = await this.callRpc(hub, 'RetrieveUserQuotaSummary');
    }

    let tierName: string | undefined;
    let userName: string | undefined;
    let userEmail: string | undefined;
    let promptCredits: number | undefined;
    let flowCredits: number | undefined;
    let models: ModelQuotaInfo[] = [];

    try {
      const statusRes = await this.callRpc<{
        userStatus?: {
          name?: string;
          email?: string;
          userTier?: { name?: string };
          planStatus?: {
            availablePromptCredits?: number;
            availableFlowCredits?: number;
          };
          cascadeModelConfigData?: {
            clientModelConfigs?: Array<{
              label?: string;
              modelOrAlias?: { model?: string };
              quotaInfo?: { remainingFraction?: number; resetTime?: string };
            }>;
          };
        };
      }>(hub, 'GetUserStatus');

      const u = statusRes.userStatus;
      if (u) {
        tierName = u.userTier?.name;
        userName = u.name;
        userEmail = u.email;
        promptCredits = u.planStatus?.availablePromptCredits;
        flowCredits = u.planStatus?.availableFlowCredits;
        models = (u.cascadeModelConfigData?.clientModelConfigs ?? [])
          .filter((m) => m.label && m.quotaInfo && typeof m.quotaInfo.remainingFraction === 'number')
          .map((m) => ({
            label: m.label!,
            model: m.modelOrAlias?.model ?? '',
            remainingFraction: m.quotaInfo?.remainingFraction,
            resetTime: m.quotaInfo?.resetTime,
          }));
      }
    } catch {
      // UserStatus is optional enrichment; primary quota data already succeeded
    }

    return {
      groups: quotaRes.response?.groups ?? [],
      summaryDescription: quotaRes.response?.description,
      tierName,
      userName,
      userEmail,
      promptCredits,
      flowCredits,
      models,
      fetchedAt: Date.now(),
      hubPort: hub.httpPort,
    };
  }
}

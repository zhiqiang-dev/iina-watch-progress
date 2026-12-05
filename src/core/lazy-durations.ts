export interface DurationCandidate { id: string; path: string; }
export const MAX_DURATION_REQUESTS = 64;
const FAILURE_TTL = 5 * 60_000, MAX_FAILURES = 512;
type Schedule = (callback: () => void, delay: number) => () => void;

/** One global worker; requests replace each viewport's old work rather than accumulate on scroll. */
export class LazyDurations {
  private readonly requests = new Map<string, DurationCandidate[]>();
  private readonly failures = new Map<string, number>();
  private cancelTimer?: () => void;
  private running = false;
  constructor(private readonly probe: (path: string) => Promise<number | undefined>,
    private readonly needed: (id: string) => boolean,
    private readonly accept: (id: string, duration: number) => void,
    private readonly schedule: Schedule = (callback, delay) => {
      const timer = setTimeout(callback, delay); return () => clearTimeout(timer);
    }, private readonly now = () => Date.now()) {}

  request(player: string, candidates: DurationCandidate[]): void {
    this.requests.delete(player);
    if (candidates.length) this.requests.set(player, candidates.slice(0, MAX_DURATION_REQUESTS));
    if (!this.requests.size) { this.cancelTimer?.(); this.cancelTimer = undefined; }
    else this.enqueue();
  }
  private candidate(): { player: string; file: DurationCandidate } | undefined {
    const now = this.now();
    for (const [player, files] of this.requests) for (const file of files) {
      const failedAt = this.failures.get(file.id);
      if (this.needed(file.id) && (failedAt === undefined || now < failedAt || now - failedAt >= FAILURE_TTL)) return { player, file };
    }
  }
  private enqueue(): void {
    if (this.running || this.cancelTimer || !this.candidate()) return;
    this.cancelTimer = this.schedule(() => { this.cancelTimer = undefined; void this.run(); }, 250);
  }
  private async run(): Promise<void> {
    const next = this.candidate(); if (!next) return;
    this.running = true;
    // Rotate owners so one long list cannot starve another visible window.
    const files = this.requests.get(next.player)!;
    this.requests.delete(next.player); this.requests.set(next.player, files);
    try {
      const duration = await this.probe(next.file.path);
      if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
        const wanted = [...this.requests.values()].some(files => files.some(file => file.id === next.file.id));
        if (wanted && this.needed(next.file.id)) this.accept(next.file.id, duration);
      } else this.failed(next.file.id);
    } catch { this.failed(next.file.id); }
    finally { this.running = false; this.enqueue(); }
  }
  private failed(id: string): void {
    this.failures.delete(id); this.failures.set(id, this.now());
    if (this.failures.size > MAX_FAILURES) this.failures.delete(this.failures.keys().next().value!);
  }
}

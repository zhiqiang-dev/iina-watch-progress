/** Wait for the list to settle; scrolling replaces pending IDs and hidden views cancel work. */
export class VisibleDurations {
  private key = "";
  private timer?: number;
  private sent = false;
  private first = true;
  private range = "";
  private sentIds = new Set<string>();
  constructor(private readonly send: (ids: string[]) => void) {}
  update(input: string[], range: string): void {
    const ids = [...new Set(input)].slice(0, 32), key = JSON.stringify(ids);
    const moved = this.range !== range; this.range = range;
    if (this.key === key && !moved) return;
    this.key = key;
    this.cancel();
    if (moved && this.sent) { this.send([]); this.sent = false; this.sentIds.clear(); }
    if (!ids.length) { if (this.sent) this.send([]); this.sent = false; return; }
    // Metadata patches remove known IDs but need not restart the remaining batch.
    if (this.sent && ids.every(id => this.sentIds.has(id))) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined; this.first = false; this.sent = true; this.sentIds = new Set(ids); this.send(ids);
    }, this.first ? 1500 : 400);
  }
  reset(): void {
    this.cancel(); this.key = ""; this.range = ""; this.first = true; this.sentIds.clear();
    if (this.sent) this.send([]);
    this.sent = false;
  }
  private cancel(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
}

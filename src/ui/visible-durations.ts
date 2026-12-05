/** Wait for the list to settle; scrolling replaces pending IDs and hidden views cancel work. */
export class VisibleDurations {
  private key = "";
  private timer?: number;
  private sent = false;
  private first = true;
  constructor(private readonly send: (ids: string[]) => void) {}
  update(input: string[]): void {
    const ids = [...new Set(input)].slice(0, 32), key = JSON.stringify(ids);
    if (this.key === key) return;
    this.key = key;
    this.cancel();
    if (!ids.length) { if (this.sent) this.send([]); this.sent = false; return; }
    this.timer = window.setTimeout(() => {
      this.timer = undefined; this.first = false; this.sent = true; this.send(ids);
    }, this.first ? 1500 : 400);
  }
  reset(): void {
    this.cancel(); this.key = ""; this.first = true;
    if (this.sent) this.send([]);
    this.sent = false;
  }
  private cancel(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
}

type RowAction = "toggle-playback" | "complete" | "reset" | "reveal-file";
interface MenuRecord { name: string; active: boolean; paused: boolean; completed: boolean; readOnly: boolean; }

/** Keep the opened row as the action target, even when playback changes underneath it. */
export class RowMenu {
  private id?: string;
  constructor(private readonly menu: HTMLElement, private readonly list: HTMLElement,
    private readonly describe: (id: string) => MenuRecord | undefined,
    private readonly select: (id: string) => void,
    act: (type: RowAction, id: string) => void) {
    list.addEventListener("contextmenu", event => {
      const id = (event.target as HTMLElement).closest<HTMLElement>(".video-row")?.dataset.id;
      if (!id || !describe(id)) return;
      event.preventDefault(); this.open(id, event.clientX, event.clientY);
    });
    list.addEventListener("scroll", () => this.close(), { passive: true });
    window.addEventListener("resize", () => this.close());
    document.addEventListener("pointerdown", event => { if (!menu.contains(event.target as Node)) this.close(); });
    document.addEventListener("click", event => { if (!menu.contains(event.target as Node)) this.close(); });
    menu.addEventListener("click", event => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-row-action]");
      const id = this.id;
      if (!button || button.disabled || !id || !describe(id)) return;
      this.refresh();
      if (button.disabled) return;
      const type = button.dataset.rowAction as RowAction;
      this.close(true); act(type, id);
    });
    menu.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); this.close(true); }
      else if (event.key === "Tab") this.close();
      else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const buttons = this.buttons(), current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
          (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[index]?.focus();
      }
    });
  }
  open(id: string, x?: number, y?: number): void {
    if (!this.describe(id)) return;
    this.id = id; this.select(id); this.refresh(); this.menu.hidden = false;
    const origin = this.list.getBoundingClientRect(), bounds = this.menu.getBoundingClientRect();
    this.menu.style.left = `${Math.max(8, Math.min(x ?? origin.left + 16, window.innerWidth - bounds.width - 8))}px`;
    this.menu.style.top = `${Math.max(8, Math.min(y ?? origin.top + 12, window.innerHeight - bounds.height - 8))}px`;
    this.buttons()[0]?.focus();
  }
  refresh(): void {
    if (!this.id) return;
    const record = this.describe(this.id);
    if (!record) { this.close(); return; }
    const title = this.menu.querySelector<HTMLElement>(".row-menu-title")!;
    title.textContent = record.name; title.title = record.name;
    for (const button of this.menu.querySelectorAll<HTMLButtonElement>("[data-row-action]")) {
      const action = button.dataset.rowAction;
      button.disabled = (action === "complete" && record.completed) || ((action === "complete" || action === "reset") && record.readOnly);
      if (action === "toggle-playback") button.textContent = record.active ? record.paused ? "继续播放" : "暂停播放" : "播放视频";
    }
  }
  close(restoreFocus = false): void {
    if (!this.id) return;
    this.id = undefined; this.menu.hidden = true;
    if (restoreFocus) this.list.focus({ preventScroll: true });
  }
  private buttons(): HTMLButtonElement[] { return [...this.menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")]; }
}

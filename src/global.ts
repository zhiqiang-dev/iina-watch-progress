import { filePort, validSample } from "./adapter/iina-api";
import { JsonStorage } from "./storage/json-storage";
import { Repository } from "./storage/repository";
import { Coordinator } from "./core/coordinator";
import { MSG } from "./messaging/message-bus";
import { object } from "./storage/migration";
import { DeferredGlobalMessages, onNativeMessage } from "./messaging/native-messages";
import { mergeRecordMessages } from "./messaging/record-updates";
import { DEFAULT_SAVE_INTERVAL } from "./models/settings";
import { createDurationProbe } from "./adapter/duration-probe";
import { LazyDurations, MAX_DURATION_REQUESTS } from "./core/lazy-durations";

const globalAPI = iina.global;
const outbound = new DeferredGlobalMessages(
  (player, name, wire) => globalAPI.postMessage(player, name, wire),
  callback => { setTimeout(callback, 1); },
  error => iina.console.error(`Watch Progress message: ${String(error)}`),
);
const repository = new Repository(new JsonStorage(filePort(iina.file)));
const coordinator = new Coordinator(repository,
  (player, state) => outbound.post(player, MSG.records, state, mergeRecordMessages),
  player => outbound.post(player, MSG.reset, null));
const durations = new LazyDurations(createDurationProbe(iina.utils, path => iina.file.exists(path)),
  id => !repository.storage.state.readOnly && repository.data.videos[id]?.duration === 0,
  (id, duration) => coordinator.duration(id, duration, Date.now()));

function on(name: string, handler: (data: Record<string, unknown>, player: string) => void): void {
  onNativeMessage(globalAPI, name, (data: unknown, player?: string) => {
    if (!player || !object(data)) return;
    try { handler(data, player); }
    catch (error) { iina.console.error(`Watch Progress: ${String(error)}`); }
  });
}

on(MSG.sync, (data, player) => {
  if (Array.isArray(data.paths) && data.paths.every(path => typeof path === "string")) {
    durations.request(player, []);
    coordinator.sync(player, data.paths, Date.now(), Number.isSafeInteger(data.scope) && (data.scope as number) >= 0 ? data.scope as number : 0);
  }
});
on(MSG.durations, (data, player) => {
  if (!Array.isArray(data.ids) || data.ids.length > MAX_DURATION_REQUESTS || !data.ids.every(id => typeof id === "string") ||
    !Number.isSafeInteger(data.scope)) return;
  const candidates = coordinator.durationCandidates(player, data.ids, data.scope as number);
  if (candidates) durations.request(player, candidates);
});
on(MSG.begin, (data, player) => {
  if (typeof data.session === "string" && typeof data.path === "string")
    coordinator.begin(player, data.session, data.path, Date.now());
});
on(MSG.sample, (data, player) => {
  if (typeof data.session === "string" && validSample(data.sample))
    coordinator.sample(player, data.session, data.sample, data.flush === true);
});
on(MSG.end, (data, player) => {
  if (typeof data.session === "string") coordinator.end(player, data.session, Date.now());
});
on(MSG.mark, (data, player) => {
  if (typeof data.id === "string" && typeof data.completed === "boolean")
    coordinator.mark(player, data.id, data.completed, Date.now());
});
on(MSG.settings, data => {
  const intervalChanged = repository.setSaveInterval(data.saveIntervalSeconds);
  const thresholdChanged = repository.setThreshold(data.threshold);
  if (intervalChanged || thresholdChanged) {
    repository.flush(Date.now());
    coordinator.publishAll();
    if (intervalChanged) scheduleAutosave();
  }
});
on(MSG.disconnect, (_data, player) => { durations.request(player, []); coordinator.disconnect(player, Date.now()); });

let autosaveTimer: string | undefined;
function scheduleAutosave(): void {
  if (autosaveTimer) clearInterval(autosaveTimer);
  autosaveTimer = undefined;
  if (repository.storage.state.readOnly) return;
  autosaveTimer = setInterval(() => {
    const state = repository.storage.state;
    if (state.dirty) {
      const previousError = state.error, previousRetry = state.nextRetryAt;
      const saved = repository.flush(Date.now());
      if (saved || state.error !== previousError || state.nextRetryAt !== previousRetry) coordinator.publishAll();
    }
  }, (repository.data.settings.saveIntervalSeconds ?? DEFAULT_SAVE_INTERVAL) * 1000);
}
scheduleAutosave();
iina.console.log("Watch Progress: global storage ready");

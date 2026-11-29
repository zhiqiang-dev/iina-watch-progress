import { describe, expect, it } from "vitest";
import { VideoListModel, type VideoFilter, type VideoSort } from "../src/ui/video-list-model";
import { createRecord } from "../src/core/progress-engine";
import type { VideoRecord } from "../src/models/video-record";

function fixture(count = 100): VideoRecord[] {
  return Array.from({ length: count }, (_, index) => ({ ...createRecord(`/Course/视频 ${index + 1}.mp4`, 1),
    duration: 100, position: index % 100, progress: (index % 100) / 100,
    status: index % 3 === 0 ? "completed" : index % 3 === 1 ? "watching" : "unwatched", lastPlayedAt: index }));
}
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
function reference(records: VideoRecord[], filter: VideoFilter, search: string, sort: VideoSort): string[] {
  const words = search.normalize("NFKC").trim().toLocaleLowerCase().split(/\s+/);
  return records.filter(record => (filter === "all" || record.status === filter) && words.every(word => record.fileName.normalize("NFKC").toLocaleLowerCase().includes(word)))
    .sort((a, b) => (sort === "progress" ? b.progress - a.progress : sort === "recent" ? b.lastPlayedAt - a.lastPlayedAt : 0) ||
      collator.compare(a.fileName, b.fileName) || a.id.localeCompare(b.id)).map(record => record.id);
}
describe("incremental video list", () => {
  it("updates only the shifted interval for adjacent moves in a ten-thousand-item list", () => {
    const records = fixture(10000).map((record, index) => ({ ...record, progress: index / 20000 }));
    const model = new VideoListModel(); model.replace(records); model.setQuery("all", "", "progress");
    const moving = model.records.get(model.ids[5]!)!, before = model.indexUpdates;
    const progress = (model.records.get(model.ids[3]!)!.progress + model.records.get(model.ids[4]!)!.progress) / 2;
    model.apply([{ ...moving, progress }]); expect(model.indexOf(moving.id)).toBe(4);
    expect(model.indexUpdates - before).toBe(2);
    model.apply([moving]); expect(model.indexOf(moving.id)).toBe(5); expect(model.indexUpdates - before).toBe(4);
    model.ids.forEach((id, index) => expect(model.indexOf(id)).toBe(index));
    expect(model.ids).toEqual(reference([...model.records.values()], "all", "", "progress"));
  });
  it("uses a common time-column width across visible and hidden videos, including hours and unknown durations", () => {
    const records = fixture(1000), model = new VideoListModel();
    records[999] = { ...records[999]!, duration: 3661 };
    model.replace(records); model.setQuery("all", "视频 1", "name"); expect(model.timeCharacters).toBe(8);
    model.apply([{ ...records[999]!, duration: 360000 }]); expect(model.timeCharacters).toBe(9);
    model.replace([{ ...records[0]!, duration: 0, position: 0 }]); expect(model.timeCharacters).toBe(5);
  });
  it("reuses sorting for changing searches/filters and invalidates changed sort keys including hidden records", () => {
    const records = fixture(1000), model = new VideoListModel(); model.replace(records);
    for (const filter of ["all", "completed", "watching", "unwatched"] as VideoFilter[]) {
      for (const search of ["视频", "视频 1", "视频 12", ""]) {
        model.setQuery(filter, search, "name");
        expect(model.ids).toEqual(reference(records, filter, search, "name"));
      }
    }
    expect(model.fullSorts).toBe(1);
    model.setQuery("all", "", "recent"); expect(model.fullSorts).toBe(2);
    model.setQuery("all", "不存在", "recent");
    records[0] = { ...records[0]!, lastPlayedAt: 99999 }; model.apply([records[0]]);
    model.setQuery("all", "", "recent"); expect(model.ids[0]).toBe(records[0].id);
    expect(model.fullSorts).toBe(3);
    model.setQuery("all", "", "name");
    records[0] = { ...records[0], fileName: "最后一节.mp4" }; model.apply([records[0]]);
    model.setQuery("all", "", "name");
    model.setQuery("watching", "", "name");
    expect(model.ids).toEqual(reference(records, "watching", "", "name"));
  });
  it("does not move rows when updated progress/recent values remain between their neighbors", () => {
    const records = fixture(1000), model = new VideoListModel(); model.replace(records); model.setQuery("all", "", "recent");
    const top = model.records.get(model.ids[0]!)!, revision = model.orderRevision;
    for (let tick = 1; tick <= 100; tick++) model.apply([{ ...top, lastPlayedAt: 10000 + tick }]);
    expect(model.orderRevision).toBe(revision); expect(model.moves).toBe(0); expect(model.indexOf(top.id)).toBe(0);
    model.apply([{ ...records[0]!, lastPlayedAt: 20000 }]);
    expect(model.indexOf(records[0]!.id)).toBe(0); expect(model.indexOf(top.id)).toBe(1);
    model.ids.forEach((id, index) => expect(model.indexOf(id)).toBe(index));
    model.setQuery("all", "", "progress");
    const current = model.records.get(model.ids[0]!)!, moves = model.moves;
    model.apply([{ ...current, progress: 1 }]); expect(model.moves).toBe(moves);
  });
  it("matches multiple filename keywords in any order", () => {
    const model = new VideoListModel();
    const record = createRecord("/Course/058 第8章 德国教育.mp4", 1);
    model.replace([record]); model.setQuery("all", "德国 058", "name"); expect(model.ids).toEqual([record.id]);
    model.setQuery("all", "058 法国", "name"); expect(model.ids).toEqual([]);
  });
  it("does not fully sort the folder on normal progress samples", () => {
    const model = new VideoListModel(); model.replace(fixture(1000));
    const ids = [...model.ids], sorts = model.fullSorts;
    for (let tick = 1; tick <= 100; tick++) {
      const record = model.records.get(ids[5]!)!;
      model.apply([{ ...record, position: tick, progress: tick / 100, lastPlayedAt: 1000 + tick }]);
    }
    expect(model.ids).toEqual(ids);
    expect(model.fullSorts).toBe(sorts);
  });
  it.each(["name", "progress", "recent"] as VideoSort[])("matches a full recompute for %s order, filters and resets", sort => {
    for (const filter of ["all", "completed", "watching", "unwatched"] as VideoFilter[]) {
      const model = new VideoListModel(); const records = fixture(75);
      model.replace(records); model.setQuery(filter, "视频", sort);
      for (let tick = 0; tick < 120; tick++) {
        const index = (tick * 37) % records.length, old = records[index]!;
        records[index] = { ...old, progress: (tick % 100) / 100,
          lastPlayedAt: tick % 5 === 0 ? 0 : 1000 + tick,
          status: tick % 4 === 0 ? "completed" : tick % 4 === 1 ? "watching" : "unwatched" };
        model.apply([records[index]!]);
        expect(model.ids).toEqual(reference(records, filter, "视频", sort));
        model.ids.forEach((id, index) => expect(model.indexOf(id)).toBe(index));
        expect(model.completed).toBe(records.filter(record => record.status === "completed").length);
        expect(model.watching).toBe(records.filter(record => record.status === "watching").length);
        const candidate = records.filter(record => record.status !== "completed").sort((a, b) =>
          b.lastPlayedAt - a.lastPlayedAt || collator.compare(a.fileName, b.fileName) || a.id.localeCompare(b.id))[0];
        expect(model.continueRecord?.id).toBe(candidate?.id);
      }
    }
  });
  it("ignores out-of-scope records and supports searching after a rename", () => {
    const model = new VideoListModel(); const records = fixture(3); model.replace(records);
    model.setQuery("all", "不存在", "name"); expect(model.ids).toEqual([]);
    const renamed = { ...records[0]!, fileName: "不存在.mp4" }; model.apply([renamed, createRecord("/Other/a.mp4", 1)]);
    expect(model.ids).toEqual([renamed.id]); expect(model.total).toBe(3);
  });
});

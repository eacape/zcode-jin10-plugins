// ZCode 扩展入口：把 core 接到宿主 ctx。激活期不做任何网络 I/O（宿主时限很短）
import { writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { createCore, STATE_URI } from "./ext/core.mjs";

let disposables = [];
let core = null;

// 诊断：激活失败时把原因落盘，便于排查（宿主只把失败原因显示在 UI 上）
function diag(ctx, stage, err) {
  const msg = `[jin10-market] ${stage}: ${err?.stack ?? err}\n`;
  try { console.error(msg); } catch { /* ignore */ }
  if (stage === "activated") return;
  const targets = [ctx?.extension?.dataPath, "/tmp"].filter(Boolean);
  for (const dir of targets) {
    try { appendFileSync(join(dir, "jin10-market.log"), `${new Date().toISOString()} ${msg}`); } catch { /* ignore */ }
  }
}

async function activate(ctx) {
  disposables = [];
  const views = new Set();
  try {
    core = createCore({
      settingsGet: () => ctx.settings.get(),
      settingsSet: (patch) => ctx.settings.update(patch),
      log: (...a) => console.warn("[jin10-market]", ...a),
    });

    // 插槽更新：宿主在未声明时会同步抛错，这里必须兜住，不能让激活失败
    const updateSlot = (id, patch) => {
      try {
        const r = ctx.slots.update(id, patch, "app");
        if (r && typeof r.catch === "function") r.catch((e) => console.warn(`[jin10-market] slot ${id}:`, e?.message ?? e));
      } catch (e) {
        console.warn(`[jin10-market] slot ${id} 失败:`, e?.message ?? e);
      }
    };
    disposables.push(core.onChange((patch) => {
      if (patch.chip) updateSlot("chip", patch.chip);
      if (patch.nav) updateSlot("nav", patch.nav);
      for (const v of views) { try { v.notify(STATE_URI); } catch { /* 视图已关闭 */ } }
    }));

    try { disposables.push(ctx.settings.onDidChange(() => { void core.reload(); })); } catch { /* 宿主不支持 */ }

    const viewDef = () => ({
      entry: "./view/market.html",
      onDidOpen(view) {
        views.add(view); core.setActive(true);
        view.onDidClose(() => { views.delete(view); core.setActive(views.size > 0); });
      },
      tools: {
        ...core.tools,
        // 视图里没有 ui/message 通道（sendFollowUpMessage 必失败），
        // 改由扩展侧 workbench.startDraft 把提示词填进对话输入框
        ask_ai: {
          description: "把一段提示词送进当前对话输入框（视图「让 AI 解读」用）",
          inputSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] },
          async run({ prompt } = {}) {
            const text = String(prompt ?? "").trim();
            if (!text) return { ok: false, error: "内容为空" };
            try {
              await ctx.workbench.startDraft({ text });
              return { ok: true };
            } catch (e) {
              return { ok: false, error: e?.message ?? String(e) };
            }
          },
        },
      },
      resources: {
        [STATE_URI]: { mimeType: "application/json", read: async () => JSON.stringify({ at: core.state.quotesAt }) },
      },
    });
    disposables.push(ctx.views.register("market", viewDef()));
    disposables.push(ctx.views.register("market-side", viewDef()));
    disposables.push(ctx.commands.register("open-market", async () => { await ctx.views.open("market", "app"); }));

    await core.start();   // 只读设置，不联网
    diag(ctx, "activated", "ok");
  } catch (e) {
    diag(ctx, "activate 失败", e);
    throw e;
  }
}

function deactivate() {
  for (const d of disposables) { try { d?.dispose?.(); } catch { /* ignore */ } }
  disposables = [];
  core?.stop().catch(() => {});
  core = null;
}

export { activate, deactivate };

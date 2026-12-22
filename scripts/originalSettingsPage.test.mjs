// node --test scripts/originalSettingsPage.test.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const server = await createServer({
  logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => server.close());

const { buildOriginalSettingsPage } = await server.ssrLoadModule("/src/components/originalSettingsPage.ts");
const { DEFAULT_EDITOR_OPTION_SETTINGS } = await server.ssrLoadModule("/src/chartCore.ts");
const { originalRef } = await server.ssrLoadModule("/src/components/originalPrefabModel.ts");

test("动作模式 disables Live2D and persists 轻量/通常 selections", () => {
  let draft = {
    options: structuredClone(DEFAULT_EDITOR_OPTION_SETTINGS),
    fps: 120,
    alpha: 100,
    combo: true,
  };
  const update = change => { draft = change(draft); };

  const page = buildOriginalSettingsPage(1, draft, update);
  const graphicsMgr = originalRef(page.model.components.get(790).data.radioButtonManager);
  const radio = page.bindings.radios[graphicsMgr];
  assert.deepEqual(radio.disabledOptions, [0]);

  radio.onChange(2);
  assert.equal(draft.options.simulatorSettings.lightGraphicsMode, true);
  radio.onChange(1);
  assert.equal(draft.options.simulatorSettings.lightGraphicsMode, false);
});

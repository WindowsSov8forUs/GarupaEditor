import { useLayoutEffect, useState } from "react";
import { BestdoriLoginModal } from "../components/BestdoriLoginModal";
import {
  OriginalFormButton, OriginalFormMessage, OriginalFormSubtitle, ORIGINAL_FORM_BUTTON_WIDTH, TRANSFER_PAGE_PADDING_X,
} from "../components/OriginalFormParts";
import { OriginalSprite } from "../components/OriginalUi";
import { OriginalTransferDialog } from "../components/OriginalTransferDialog";
import { OriginalAuthoredDialog } from "../components/OriginalAuthoredDialog";
import { OriginalPrefabModel, type OriginalPrefab } from "../components/originalPrefabModel";
import menuDialog from "../data/title/originalTitleMenuDialog.json";
import bestdoriIcon from "../assets/icons/bestdori.webp?url&no-inline";
import { BuiltinResourcePresentationProvider } from "../resources/applicationResourceContext";
import { listApplicationBuiltinImages } from "../resources/builtin/builtinResourceCatalog";
import { useBestdoriAccount } from "./useBestdoriAccount";
import { openExternalUrl, PROJECT_REPOSITORY_URL, releaseDate } from "./updateCheck";
import { checkFromMenu, downloadUpdate, reloadForUpdate, type UpdateOffer } from "./updateOffer";
import { APP_VERSION, APP_VERSION_LABEL } from "./appVersion";
import { describeFailure, userFacingReason } from "../services/userFacingError";
import { appLog } from "../logging/applicationLogger";

/** The title's own credit line (in place of the original's copyright). */
export const TITLE_CREDIT_TEXT = "@WindowsSov8forUs 开发非官方程序，由 Claude 协助";
/**
 * 关于: the name and version (filled in where it is shown), what the program is, who made it, and the unofficial
 * notice. Versions are shown bare, as the title's corner shows them.
 */
const ABOUT_LINES = [
  "",
  "扩展的、多平台的 Garupa 自制谱制作与预览工具",
  "开发者：@WindowsSov8forUs（Claude 协助）",
  "开源许可：Apache-2.0（仅限本项目源代码）",
  "本程序为非官方工具，与原作官方及 Bestdori 无关；\n程序内使用的原作素材归原权利人所有，仅供非商业交流",
];

/** The title runs before the resource store: its windows and corner widgets draw from the packaged images. */
export const TITLE_BUILTIN_URLS = new Map(listApplicationBuiltinImages().map(entry => [entry.slot, entry.url]));

/*
 * The menu window is the original title menu (TitleMenuDialog, CN 10.1.3): its window, header and three-column grid of
 * icon buttons, with the close button below. The editor's three items take the first row: Bestdori 账号 is the source's
 * account button (moved up from its second-row slot, with Bestdori's icon), 关于 the licence button, 检查更新 the cache
 * button (moved to the right slot). The source's other items stay hidden, as they are by default.
 *
 * The prefab's window holds three rows (480 tall, rows 88 apart). The CN client, showing two (its four default items),
 * draws it about 80 shorter (900×401 measured on a 10.1.3 device), the header and rows 44 lower and the close button 44
 * higher; with the editor's one row it is taken as two such steps shorter (not seen on the device).
 */
const MENU_ROW_PITCH = 88, MENU_ROW_SHRINK = 80, MENU_UNUSED_ROWS = 2;
const MENU_ACCOUNT_BUTTON = 126, MENU_ABOUT_BUTTON = 150, MENU_UPDATE_BUTTON = 140, MENU_OK_BUTTON = 153;
const MENU_MODEL = (() => {
  const source = new OriginalPrefabModel(menuDialog as unknown as OriginalPrefab);
  const node = (path: string) => source.nodeAt(path).id;
  const icon = (button: string) => source.componentAt(node(`Window/Row1/${button}/icon`), "UISprite")!.id;
  const label = (button: string) => source.componentAt(node(`Window/Row1/${button}/ButtonLabel`), "UILabel")!.id;
  const title = source.componentAt(node("Window/Header/Title"), "UILabel")!.id;
  const frame = source.componentAt(node("Window"), "UISprite")!;
  const ok = source.componentAt(node("Window/ButtonOK/ButtonLabel"), "UILabel")!.id;
  const shift = MENU_ROW_PITCH / 2 * MENU_UNUSED_ROWS, at = (path: string) => source.nodeAt(path).position;
  return new OriginalPrefabModel(source.prefab, {
    nodes: {
      [node("Window/Header")]: { y: at("Window/Header").y - shift },
      [node("Window/Row1")]: { y: at("Window/Row1").y - shift },
      [node("Window/ButtonOK")]: { y: at("Window/ButtonOK").y + shift },
      [node("Window/Row1/btnAccountSelect")]: { y: 0 },
      [node("Window/Row1/buttonCacheClear")]: { x: 256 },
      [node("Window/Row1/buttonShowPrivacy")]: { active: false },
      // Bestdori's own icon is drawn in place of the account button's (see MENU_ACCOUNT_ICON).
      [node("Window/Row1/btnAccountSelect/icon")]: { active: false },
    },
    components: {
      [frame.id]: { mHeight: frame.data.mHeight - MENU_ROW_SHRINK * MENU_UNUSED_ROWS },
      [ok]: { mText: "关闭" },
      [title]: { mText: "菜单" },
      // 关于 and 检查更新 take the menu atlas's information and renewal icons. icon_info_pink has no transparent margin:
      // it is drawn smaller than the source's padded icons so that it looks as large.
      [icon("buttonShowLicense")]: { mSpriteName: "icon_info_pink", mWidth: 58, mHeight: 58 },
      [icon("buttonCacheClear")]: { mSpriteName: "icon_code" },
      [label("btnAccountSelect")]: { mText: "Bestdori 账号" },
      [label("buttonShowLicense")]: { mText: "关于" },
      [label("buttonCacheClear")]: { mText: "检查更新" },
    },
  });
})();

/** Where Bestdori's icon is drawn: the account button's icon, in the window's coordinates (y up), and its size. */
const MENU_ACCOUNT_ICON = (() => {
  const icon = MENU_MODEL.nodeAt("Window/Row1/btnAccountSelect/icon");
  const at = MENU_MODEL.transform(icon.id), windowAt = MENU_MODEL.transform(MENU_MODEL.nodeAt("Window").id);
  // As large as the source icon shows (icon_data_take_over: 67×64 at its node's scale, a little margin inside).
  return { x: at.x - windowAt.x, y: at.y - windowAt.y, size: 64 * at.scaleY * 0.9 };
})();

export type TitleWindow = "menu" | "about" | "update" | UpdateOffer | null;

/**
 * The windows behind the title's menu button: the menu itself (Bestdori 账号, 关于, 检查更新) and the three it opens.
 * `window` is which one is open; the account window is the editor's own login window.
 */
export function TitleMenuDialogs({ window, onWindow }: { window: TitleWindow; onWindow(next: TitleWindow): void }) {
  const [notice, setNotice] = useState("");
  const account = useBestdoriAccount({ report: setNotice });
  const close = () => onWindow(null);
  const buttonRow = { minWidth: 2 * ORIGINAL_FORM_BUTTON_WIDTH + 2 * TRANSFER_PAGE_PADDING_X };
  return <BuiltinResourcePresentationProvider urls={TITLE_BUILTIN_URLS}>
    <OriginalAuthoredDialog open={window === "menu"} model={MENU_MODEL} onClose={close} bindings={{ buttons: {
      [MENU_ACCOUNT_BUTTON]: { label: "Bestdori 账号", action: () => { onWindow(null); account.open(); } },
      [MENU_ABOUT_BUTTON]: { label: "关于", action: () => onWindow("about") },
      [MENU_UPDATE_BUTTON]: { label: "检查更新", action: () => onWindow("update") },
      [MENU_OK_BUTTON]: { label: "关闭", action: close },
    } }}>
      <img src={bestdoriIcon} alt="" draggable={false} style={{ position: "absolute", pointerEvents: "none", zIndex: 12,
        width: MENU_ACCOUNT_ICON.size, height: MENU_ACCOUNT_ICON.size, left: MENU_ACCOUNT_ICON.x - MENU_ACCOUNT_ICON.size / 2,
        top: -MENU_ACCOUNT_ICON.y - MENU_ACCOUNT_ICON.size / 2 }} />
    </OriginalAuthoredDialog>
    <OriginalTransferDialog open={window === "about"} title="关于" fitContent onClose={close}>
      <div className="transfer-body">
        <div className="transfer-page" style={{ overflow: "visible" }}>
          {ABOUT_LINES.map((line, index) => <OriginalFormMessage key={index}
            text={index === 0 ? `GarupaEditor  ${APP_VERSION_LABEL}` : line} lines={line.split("\n").length} />)}
        </div>
        <div className="transfer-actions" style={buttonRow}>
          <OriginalFormButton tone="pink" onClick={() => void openExternalUrl(PROJECT_REPOSITORY_URL)}>项目主页</OriginalFormButton>
          <OriginalFormButton onClick={close}>关闭</OriginalFormButton>
        </div>
      </div>
    </OriginalTransferDialog>
    <TitleUpdateDialog source={window === "update" ? "menu" : typeof window === "object" ? window : null}
      onClose={close} />
    <BestdoriLoginModal {...account.modalProps} errorMessage={notice || account.modalProps.errorMessage}
      onClose={() => { setNotice(""); account.modalProps.onClose(); }}
      onSubmit={() => { setNotice(""); account.modalProps.onSubmit(); }} />
  </BuiltinResourcePresentationProvider>;
}

/** Keep the original update dialog’s vertical inset around single messages (design px). */
const UPDATE_MESSAGE_PADDING = 14;
/** Release notes use their own line height, independent of the 1.35 set on .transfer-authored-content. */
const UPDATE_NOTES_LINE_HEIGHT = 1.5;

type UpdateView =
  | { step: "checking" | "current" | "installing" }
  | { step: "offer" | "downloading"; offer: UpdateOffer }
  | { step: "ready"; version: string }
  | { step: "failed"; offer: UpdateOffer | null; message: string };

function updateDescription(offer: UpdateOffer) {
  if (offer.kind !== "frontend") return offer.kind === "install"
    ? "下载并安装完成后，GarupaEditor 将自动重新启动。"
    : "此版本需要更新主程序，请前往发布页下载。";
  const mb = offer.downloadBytes / (1024 * 1024);
  const size = mb < 0.1 ? "不到 0.1 MB" : `约 ${mb.toFixed(1)} MB`;
  return `需下载${size} 更新数据，下载完成后将重新载入。`;
}

function UpdateDetails({ offer }: { offer: UpdateOffer }) {
  const date = offer.kind === "frontend" ? "" : releaseDate(offer.publishedAt);
  const rawNotes = offer.notes.replace(/\r\n?/g, "\n").replace(/`/g, "").trim();
  const noteEntries = rawNotes ? rawNotes.split("\n").flatMap(line => {
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading) return [{ heading: true, text: heading[1]!.trim() }];
    return line.trim().length > 0 ? [{ heading: false, text: line.replace(/^[-*] /, "・") }] : [];
  }) : [];
  const versions = `${APP_VERSION} → ${offer.version}${date ? `（${date}）` : ""}`;
  return <>
    <OriginalFormMessage lines={2} text={`发现新版本 ${versions}\n${updateDescription(offer)}`} />
    {noteEntries.length > 0 && <div className="setting-block">
      <OriginalFormSubtitle text="更新内容" />
      <div style={{ position: "relative", padding: "12px 18px" }}>
        <OriginalSprite sprite="bg_form_text" scale={1} style={{ position: "absolute", inset: 0, pointerEvents: "none" }} />
        <div className="transfer-page" aria-label="更新日志" tabIndex={0}
          style={{ position: "relative", display: "block", padding: 0, lineHeight: UPDATE_NOTES_LINE_HEIGHT,
            maxHeight: `${5 * UPDATE_NOTES_LINE_HEIGHT}em`, whiteSpace: "pre-wrap", overflowWrap: "anywhere",
            overscrollBehavior: "contain" }}>
          {noteEntries.map((entry, index) => entry.heading
            ? <div key={index} style={{ fontWeight: 700, color: "var(--accent)", marginTop: index === 0 ? 0 : "0.4em" }}>{entry.text}</div>
            : <div key={index}>{entry.text}</div>)}
        </div>
      </div>
    </div>}
  </>;
}

function TitleUpdateDialog({ source, onClose }: { source: "menu" | UpdateOffer | null; onClose(): void }) {
  const [view, setView] = useState<UpdateView>({ step: "checking" });
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    if (!source) return;
    if (source !== "menu") { setView({ step: "offer", offer: source }); return; }
    const controller = new AbortController();
    setView({ step: "checking" });
    void checkFromMenu(controller.signal).then(offer => {
      if (!controller.signal.aborted) setView(offer ? { step: "offer", offer } : { step: "current" });
    }).catch(error => {
      if (controller.signal.aborted) return;
      appLog("warn", "update.check-failed", { error });
      setView({ step: "failed", offer: null, message: describeFailure("检查更新失败", error, "line") });
    });
    return () => controller.abort();
  }, [source, attempt]);

  const start = (offer: UpdateOffer) => {
    if (offer.kind === "external") { void openExternalUrl(offer.url); return; }
    setView({ step: "downloading", offer });
    void downloadUpdate(offer, () => setView({ step: "installing" })).then(result => {
      if (result === "ready") setView({ step: "ready", version: offer.version });
    }).catch(error => {
      appLog("error", "update.install-failed", { error, version: offer.version });
      const reason = userFacingReason(error) ?? (offer.kind === "frontend"
        ? "无法下载更新数据，请稍后重试。" : "无法下载或安装更新，请稍后重试或前往下载。");
      setView({ step: "failed", offer, message: `更新失败：${reason}` });
    });
  };
  const ready = view.step === "ready";
  const busy = view.step === "downloading" || view.step === "installing";
  const offer = view.step === "offer" || view.step === "downloading" ? view.offer : null;
  const title = ready ? "更新完成" : !offer ? "检查更新"
    : offer.kind === "frontend" ? "需要下载更新数据" : "发现新版本";
  const text = view.step === "checking" ? "正在检查更新……"
    : view.step === "current" ? "当前已是最新版本"
    : view.step === "installing" ? "下载完成，正在安装并重新启动……"
    : ready ? `更新数据下载完成（${view.version}）。\n点击确定后将重新载入画面以应用更新。`
    : view.step === "failed" ? view.message : "";
  const downloadUrl = view.step === "failed" && view.offer?.kind === "install" ? view.offer.url : null;
  // Give the notes and explanation the width of the three-button dialog. Short messages keep the two-button width.
  const columns = offer || downloadUrl ? 3 : 2;
  const minWidth = columns * ORIGINAL_FORM_BUTTON_WIDTH + 2 * TRANSFER_PAGE_PADDING_X;
  // Only reload can leave this dialog. Using busy would also disable the confirmation button.
  return <OriginalTransferDialog open={source !== null} title={title} fitContent busy={busy} onClose={ready ? () => {} : onClose}>
    <div className="transfer-body" style={{ minWidth }}>
      <div className="transfer-page transfer-page-static transfer-page-follows-actions" style={{ overflow: "visible" }}>
        {offer ? <UpdateDetails offer={offer} />
          : <div style={{ padding: `${UPDATE_MESSAGE_PADDING}px 0` }}><OriginalFormMessage lines={ready ? 2 : 1} text={text} /></div>}
      </div>
      {view.step !== "installing" && <div className="transfer-actions">
        {offer && <OriginalFormButton tone="pink" onClick={() => start(offer)}>
          {offer.kind === "frontend" ? "开始下载" : offer.kind === "install" ? "立即更新" : "前往下载"}
        </OriginalFormButton>}
        {view.step === "failed" && <OriginalFormButton tone="pink"
          onClick={() => view.offer ? start(view.offer) : setAttempt(value => value + 1)}>重试</OriginalFormButton>}
        {downloadUrl && <OriginalFormButton onClick={() => void openExternalUrl(downloadUrl)}>前往下载</OriginalFormButton>}
        {ready ? <OriginalFormButton tone="pink" onClick={reloadForUpdate}>确定</OriginalFormButton>
          : <OriginalFormButton onClick={onClose}>{offer ? "稍后再说" : "关闭"}</OriginalFormButton>}
      </div>}
    </div>
  </OriginalTransferDialog>;
}

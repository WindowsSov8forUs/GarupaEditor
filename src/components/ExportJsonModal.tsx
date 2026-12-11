import { OriginalTransferDialog } from "./OriginalTransferDialog";
import { useEffect, useRef, useState } from "react";
import {
  fetchBestdoriCommunityPostTags,
  type BestdoriPostTag,
  type BestdoriPostTagSearchEntry,
} from "../services/bestdori/api";
import { OriginalFormSubtitle, OriginalFormNote, OriginalFormInput, OriginalFormMessage, OriginalFormButton as OriginalButton, originalFormButtonLabelStyle } from "./OriginalFormParts";
import { OriginalMarqueeText } from "./OriginalMarquee";
import { OriginalChoiceDialog } from "./OriginalChoiceDialog";
import { OriginalRadioOptions } from "./OriginalRadioOptions";
import { OriginalRoundCaption } from "./OriginalSongDetailParts";
import { NOTGARUPA_AUTHOR_REQUIRED } from "../services/bestdori/resourceFlows";
import { OverlayDialogModal } from "./OverlayDialogModal";
import { appLog } from "../logging/applicationLogger";
import { describeFailure, userFacingReason } from "../services/userFacingError";

// Tags are Bestdori's text tags only (its other types take game IDs).
const TAG_TYPE = "text";

// A 标签备选 button's two lines (＃tag, (count)), on a tall button (64 high) so they keep clear of its edges.
const TAG_CANDIDATE_LINE_WIDTH = 150;
const TAG_CANDIDATE_LINE_HEIGHT = 24;
// The size a small button's own label prints at once shrunk to its 150 × 48 box (measured: 20), so two lines fit.
const TAG_CANDIDATE_FONT_SIZE = 20;

export type ExportModalTab = "upload-server" | "upload" | "upload-test";

/** The test server's retention choices (seconds), as its own upload page offers them; it deletes a chart after. */
export const TEST_SERVER_LIFETIMES = [3600, 10800, 21600, 43200, 86400] as const;
export const TEST_SERVER_DEFAULT_LIFETIME = 21600;
const TEST_SERVER_LIFETIME_LABELS = TEST_SERVER_LIFETIMES.map(seconds => `${seconds / 3600} 小时`);
const TEST_SERVER_VISIBILITY_LABELS = ["公开", "隐藏"];
const TEST_SERVER_RADIO_WIDTH = 150;
const TEST_SERVER_RADIO_FONT_SIZE = 25;
/** A test-server option's row: its caption, then its radios beside it. */
const TEST_SERVER_ROW_STYLE = { display: "flex", alignItems: "center", gap: 24 } as const;
const UPLOAD_TARGET_NAMES: Record<ExportModalTab, string> = { upload: " Bestdori", "upload-server": " NotGarupa", "upload-test": "测试服" };

type ExportJsonModalProps = {
  /** One page alone, without the tab strip, under this title (发布到 Bestdori: the "upload" page). */
  only?: { tab: ExportModalTab; title: string };
  open: boolean;
  uploadCommunityPostContent: string;
  /** 谱面作者 (发布到 NotGarupa only). */
  uploadChartAuthor: string;
  onUploadChartAuthorChange: (value: string) => void;
  uploadCommunityPostTags: BestdoriPostTag[];
  /** 发布到测试服: how long the server keeps the chart (seconds), and whether it is left out of the server's list. */
  uploadTestLifetime: number;
  onUploadTestLifetimeChange: (seconds: number) => void;
  uploadTestHidden: boolean;
  onUploadTestHiddenChange: (hidden: boolean) => void;
  onClose: () => void;
  onUploadCommunityPostContentChange: (value: string) => void;
  onUploadCommunityPostTagsChange: (value: BestdoriPostTag[]) => void;
  onApplyUploadCommunityChart: () => void;
  onApplyUploadNotGarupaServerChart: () => void;
  onApplyUploadTestServerChart: () => void;
};

export function ExportJsonModal({
  only,
  open,
  uploadCommunityPostContent,
  uploadChartAuthor,
  onUploadChartAuthorChange,
  uploadCommunityPostTags,
  uploadTestLifetime,
  onUploadTestLifetimeChange,
  uploadTestHidden,
  onUploadTestHiddenChange,
  onClose,
  onUploadCommunityPostContentChange,
  onUploadCommunityPostTagsChange,
  onApplyUploadCommunityChart,
  onApplyUploadNotGarupaServerChart,
  onApplyUploadTestServerChart,
}: ExportJsonModalProps) {
  const [tab, setTab] = useState<ExportModalTab>(only?.tab ?? "upload-server");
  // The tag window: 添加标签 (index null) or 编辑标签 (the tag at index); its 文本 is what 添加/保存 applies.
  const [tagEditor, setTagEditor] = useState<{ index: number | null } | null>(null);
  const [tagEditorText, setTagEditorText] = useState("");
  const [tagCandidates, setTagCandidates] = useState<BestdoriPostTagSearchEntry[]>([]);
  const [isTagCandidatesLoading, setIsTagCandidatesLoading] = useState(false);
  const [tagCandidatesError, setTagCandidatesError] = useState("");
  const [errorDialog, setErrorDialog] = useState("");
  // 上传 asks first, as 发布到测试服 does: the page it was pressed on, until answered.
  const [confirmingUpload, setConfirmingUpload] = useState<"upload" | "upload-server" | "upload-test" | null>(null);
  // An upload refused before it asks (发布到 NotGarupa without 谱面作者).
  const [uploadNotice, setUploadNotice] = useState("");
  const tagSearchSeqRef = useRef(0);

  /** Puts `nextTag` at `index` (null: after the others); a tag the others already have is not repeated. */
  const applyTag = (index: number | null, nextTag: BestdoriPostTag) => {
    const normalizedType = nextTag.type.trim();
    const normalizedData = nextTag.data.trim();
    if (!normalizedType || !normalizedData) {
      return;
    }
    const others = uploadCommunityPostTags.filter((_, currentIndex) => currentIndex !== index);
    if (others.some((tag) => tag.type === normalizedType && tag.data === normalizedData)) {
      onUploadCommunityPostTagsChange(others);
      return;
    }
    const normalized = { type: normalizedType, data: normalizedData };
    onUploadCommunityPostTagsChange(index === null ? [...uploadCommunityPostTags, normalized]
      : uploadCommunityPostTags.map((tag, currentIndex) => currentIndex === index ? normalized : tag));
  };

  const openTagEditor = (index: number | null) => {
    setTagEditor({ index });
    setTagEditorText(index === null ? "" : uploadCommunityPostTags[index]?.data ?? "");
  };

  const removeTagAt = (index: number) => {
    if (index < 0 || index >= uploadCommunityPostTags.length) {
      return;
    }
    onUploadCommunityPostTagsChange(uploadCommunityPostTags.filter((_, currentIndex) => currentIndex !== index));
  };

  useEffect(() => {
    if (open) {
      setTab(only?.tab ?? "upload-server");
      setTagEditor(null);
      setTagEditorText("");
      setTagCandidates([]);
      setTagCandidatesError("");
      setErrorDialog("");
      setIsTagCandidatesLoading(false);
      setConfirmingUpload(null);
      setUploadNotice("");
    }
  }, [open, only?.tab]);

  useEffect(() => {
    if (!open || tagEditor === null) {
      return;
    }
    const currentSeq = tagSearchSeqRef.current + 1;
    tagSearchSeqRef.current = currentSeq;
    setIsTagCandidatesLoading(true);
    setTagCandidatesError("");
    setErrorDialog("");
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await fetchBestdoriCommunityPostTags(
            TAG_TYPE,
            tagEditorText,
            true,
          );
          if (tagSearchSeqRef.current !== currentSeq) {
            return;
          }
          if (!result.result) {
            // The refusal's code is for the log; the notice stands alone, without the 标签搜索失败 prefix.
            appLog("error", "export.tag-search-refused", { code: result.code });
            setTagCandidates([]);
            setTagCandidatesError("无法搜索标签，请稍后重试。");
            setErrorDialog("无法搜索标签，请稍后重试。");
            return;
          }
          setTagCandidates(result.tags);
          setTagCandidatesError("");
        } catch (error) {
          if (tagSearchSeqRef.current !== currentSeq) {
            return;
          }
          const reason = userFacingReason(error);
          appLog("error", "export.tag-search-failed", { error });
          setTagCandidates([]);
          setTagCandidatesError(reason ?? "标签搜索失败。");
          setErrorDialog(describeFailure("标签搜索失败", error, "dialog"));
        } finally {
          if (tagSearchSeqRef.current === currentSeq) {
            setIsTagCandidatesLoading(false);
          }
        }
      })();
    }, 160);
    return () => {
      window.clearTimeout(timer);
      // Closing the picker or changing its query invalidates in-flight results.
      if (tagSearchSeqRef.current === currentSeq) tagSearchSeqRef.current++;
    };
  }, [open, tagEditor, tagEditorText]);


  // A publishing page: what the upload does, then its description and tags.
  const uploadSettings = (message: string, withAuthor = false) => (
    <>
      <OriginalFormMessage text={message} />
      {withAuthor && <div className="export-json-field">
        <OriginalFormSubtitle text="谱面作者" />
        <OriginalFormInput
          aria-label="谱面作者"
          value={uploadChartAuthor}
          onChange={(event) => onUploadChartAuthorChange(event.currentTarget.value)}
          spellCheck={false}
        />
      </div>}
      <div className="export-json-field">
        <OriginalFormSubtitle text="描述文本" />
        <OriginalFormInput multiline
          aria-label="上传描述"
          value={uploadCommunityPostContent}
          onChange={(event) => onUploadCommunityPostContentChange(event.currentTarget.value)}
          readOnly={false}
          spellCheck={false}
        />
      </div>
      <div className="setting-block">
        <OriginalFormSubtitle text="标签" />
        <div className="upload-tag-current-row">
          {uploadCommunityPostTags.map((tag, index) => (
            <OriginalButton key={`${tag.type}:${tag.data}:${index}`} size="small" title={tag.data}
              onClick={() => openTagEditor(index)}>{`＃${tag.data}`}</OriginalButton>
          ))}
          <OriginalButton size="small" onClick={() => openTagEditor(null)}>添加</OriginalButton>
        </div>
      </div>
    </>
  );

  return (
    <>
    <OriginalTransferDialog open={open} title={only?.title ?? "导出谱面"} onClose={onClose} fitContent={tab === "upload-test"}
      tabs={only ? undefined : [
              { key: "upload-server", label: "上传至服务器" },
              { key: "upload", label: "上传社区谱面" },
              { key: "upload-test", label: "上传测试服" },
            ]}
      selected={tab} onSelect={key => setTab(key as ExportModalTab)}>
        <div className="transfer-body">
          {tab === "upload-server" && (
            <div className="transfer-page">
              {uploadSettings("将上传当前谱面、歌曲信息、音频与封面，并使用当前 Bestdori 账号确认身份。", true)}
            </div>
          )}

          {tab === "upload" && (
            <div className="transfer-page">
              {uploadSettings("将上传当前谱面、歌曲信息、音频与封面，发布为 Bestdori 社区谱面。")}
            </div>
          )}

          {tab === "upload-test" && (
            // The radios' hit areas reach past their circles; they must not make the page scroll.
            <div className="transfer-page transfer-page-static" style={{ overflow: "visible" }}>
              <OriginalFormMessage text="将上传当前谱面、歌曲信息与音频到测试服，到期后将自动删除。" />
              <div style={TEST_SERVER_ROW_STYLE}>
                <OriginalRoundCaption text="保留时长" />
                <OriginalRadioOptions ariaLabel="保留时长" options={TEST_SERVER_LIFETIME_LABELS}
                  columns={TEST_SERVER_LIFETIMES.length} widthMargin={TEST_SERVER_RADIO_WIDTH} fontSize={TEST_SERVER_RADIO_FONT_SIZE}
                  value={Math.max(0, TEST_SERVER_LIFETIMES.indexOf(uploadTestLifetime as typeof TEST_SERVER_LIFETIMES[number]))}
                  onChange={index => onUploadTestLifetimeChange(TEST_SERVER_LIFETIMES[index]!)} />
              </div>
              <div style={TEST_SERVER_ROW_STYLE}>
                <OriginalRoundCaption text="谱面可见性" />
                <OriginalRadioOptions ariaLabel="谱面可见性" options={TEST_SERVER_VISIBILITY_LABELS}
                  columns={TEST_SERVER_VISIBILITY_LABELS.length} widthMargin={TEST_SERVER_RADIO_WIDTH} fontSize={TEST_SERVER_RADIO_FONT_SIZE}
                  value={uploadTestHidden ? 1 : 0} onChange={index => onUploadTestHiddenChange(index === 1)} />
              </div>
            </div>
          )}


          {tab === "upload" && (
            <div className="transfer-actions">
              <OriginalButton tone="pink" type="button" onClick={() => setConfirmingUpload("upload")}>
                <span className="btn-content">上传</span>
              </OriginalButton>
              <OriginalButton tone="gray" type="button" onClick={onClose}>
                <span className="btn-content">关闭</span>
              </OriginalButton>
            </div>
          )}

          {tab === "upload-server" && (
            <div className="transfer-actions">
              <OriginalButton tone="pink" type="button" onClick={() => {
                if (!uploadChartAuthor.trim()) setUploadNotice(NOTGARUPA_AUTHOR_REQUIRED);
                else setConfirmingUpload("upload-server");
              }}>
                <span className="btn-content">上传</span>
              </OriginalButton>
              <OriginalButton tone="gray" type="button" onClick={onClose}>
                <span className="btn-content">关闭</span>
              </OriginalButton>
            </div>
          )}

          {tab === "upload-test" && (
            <div className="transfer-actions">
              <OriginalButton tone="pink" type="button" onClick={() => setConfirmingUpload("upload-test")}>
                <span className="btn-content">上传</span>
              </OriginalButton>
              <OriginalButton tone="gray" type="button" onClick={onClose}>
                <span className="btn-content">关闭</span>
              </OriginalButton>
            </div>
          )}
        </div>
    </OriginalTransferDialog>
      <OriginalTransferDialog open={open && tagEditor !== null} title={tagEditor?.index == null ? "添加标签" : "编辑标签"}
        onClose={() => setTagEditor(null)}>
            <div className="transfer-body">
              <div className="export-tag-picker-body">
                <div className="setting-block">
                  <OriginalFormSubtitle text="文本" />
                  <OriginalFormInput
                    type="text"
                    aria-label="标签文本"
                    value={tagEditorText}
                    onChange={(event) => setTagEditorText(event.currentTarget.value)}
                  />
                </div>
                <div className="setting-block">
                  <OriginalFormSubtitle text="标签备选" />
                  <div className="export-tag-candidate-list">
                    {isTagCandidatesLoading && (
                      <OriginalFormNote text="正在搜索……" />
                    )}
                    {!isTagCandidatesLoading && !tagCandidatesError && tagCandidates.length <= 0 && (
                      <OriginalFormNote text="暂无匹配标签" />
                    )}
                    {!isTagCandidatesLoading && !tagCandidatesError && tagCandidates.map((candidate, index) => {
                      const count = `(${Math.max(0, Math.trunc(Number(candidate.count) || 0))})`;
                      return <OriginalButton
                        key={`${candidate.type}:${candidate.data}:${index}`}
                        size="tall"
                        aria-label={`＃${candidate.data} ${count}`}
                        title={candidate.data}
                        onClick={() => setTagEditorText(candidate.data)}
                        content={<div className="export-tag-candidate-lines">
                          {[`＃${candidate.data}`, count].map((line, lineIndex) => (
                            <OriginalMarqueeText key={lineIndex} text={line} width={TAG_CANDIDATE_LINE_WIDTH}
                              height={TAG_CANDIDATE_LINE_HEIGHT} textStyle={{ ...originalFormButtonLabelStyle("gray"), fontSize: TAG_CANDIDATE_FONT_SIZE }} />
                          ))}
                        </div>}
                      />;
                    })}
                  </div>
                </div>
              </div>
              <div className="transfer-actions">
                {tagEditor?.index != null && (
                  <OriginalButton tone="gray" type="button" onClick={() => {
                    removeTagAt(tagEditor.index!);
                    setTagEditor(null);
                  }}>删除</OriginalButton>
                )}
                <OriginalButton tone="gray" type="button" onClick={() => setTagEditor(null)}>关闭</OriginalButton>
                <OriginalButton tone="pink" type="button" disabled={!tagEditorText.trim()} onClick={() => {
                  applyTag(tagEditor?.index ?? null, { type: TAG_TYPE, data: tagEditorText });
                  setTagEditor(null);
                }}>{tagEditor?.index == null ? "添加" : "保存"}</OriginalButton>
              </div>
            </div>
      </OriginalTransferDialog>
      <OverlayDialogModal dialog={open && uploadNotice ? { tone: "error", message: uploadNotice } : null}
      onConfirm={() => setUploadNotice("")} onCancel={() => setUploadNotice("")} />
    <OriginalChoiceDialog open={confirmingUpload !== null} title={`发布到${UPLOAD_TARGET_NAMES[confirmingUpload ?? "upload"]}`}
      message={`是否将当前谱面上传到${UPLOAD_TARGET_NAMES[confirmingUpload ?? "upload"]}？`}
      onClose={() => setConfirmingUpload(null)} choices={[
        { label: "取消", action: () => setConfirmingUpload(null) },
        { label: "确定", tone: "pink", action: () => {
          const target = confirmingUpload;
          setConfirmingUpload(null);
          if (target === "upload-server") onApplyUploadNotGarupaServerChart();
          else if (target === "upload") onApplyUploadCommunityChart();
          else if (target === "upload-test") onApplyUploadTestServerChart();
        } },
      ]} />
    <OverlayDialogModal dialog={open && tagEditor !== null && errorDialog ? { tone: "error", message: errorDialog } : null}
        onConfirm={() => setErrorDialog("")} onCancel={() => setErrorDialog("")} />
    </>
  );
}

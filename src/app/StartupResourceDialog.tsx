import { StandardModal } from "../components/StandardModal";
import { OriginalButton } from "../components/OriginalUi";
import { BuiltinResourcePresentationProvider } from "../resources/applicationResourceContext";
import { listApplicationBuiltinImages } from "../resources/builtin/builtinResourceCatalog";

const urls = new Map(listApplicationBuiltinImages().map(entry => [entry.slot, entry.url]));

/** Use the shared original dialog, with packaged artwork even if storage bootstrap failed. */
export default function StartupResourceDialog({ error, warnings, onRetry, onContinue, title }: {
  error: string; warnings: readonly string[]; onRetry(): void; onContinue?: () => void; title?: string;
}) {
  return <BuiltinResourcePresentationProvider urls={urls}>
    <div style={{ position: "fixed", inset: 0, zIndex: 10002 }}>
      <StandardModal open title={title ?? (error ? "启动加载失败" : "提示")} hideCloseAction
        actions={<>
          <OriginalButton tone="pink" onClick={onRetry}>重试</OriginalButton>
          {!error && onContinue && <OriginalButton tone="gray" onClick={onContinue}>继续</OriginalButton>}
        </>}>
        {/* What was not downloaded is in the log (application.startup.warnings), not in front of the user. */}
        {error ? <div style={{ maxHeight: "min(320px, 40vh)", overflowY: "auto", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
          {error}
        </div> : warnings.length > 0 && <p>部分资源未下载完成，是否继续？</p>}
      </StandardModal>
    </div>
  </BuiltinResourcePresentationProvider>;
}

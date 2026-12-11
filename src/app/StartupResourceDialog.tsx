import { StandardModal } from "../components/StandardModal";
import { OriginalButton } from "../components/OriginalUi";
import { BuiltinResourcePresentationProvider } from "../resources/applicationResourceContext";
import { listApplicationBuiltinImages } from "../resources/builtin/builtinResourceCatalog";

const urls = new Map(listApplicationBuiltinImages().map(entry => [entry.slot, entry.url]));

/**
 * Use the shared original dialog, with packaged artwork even if storage bootstrap failed. With `onConfirm` the
 * text asks a question: 确定 answers it, 重试 tries the start again.
 */
export default function StartupResourceDialog({ error, onRetry, onConfirm }: {
  error: string; onRetry(): void; onConfirm?: () => void;
}) {
  return <BuiltinResourcePresentationProvider urls={urls}>
    <div style={{ position: "fixed", inset: 0, zIndex: 10002 }}>
      <StandardModal open title="错误" hideCloseAction
        actions={onConfirm ? <>
          <OriginalButton tone="gray" onClick={onRetry}>重试</OriginalButton>
          <OriginalButton tone="pink" onClick={onConfirm}>确定</OriginalButton>
        </> : <OriginalButton tone="pink" onClick={onRetry}>重试</OriginalButton>}>
        <div style={{ maxHeight: "min(320px, 40vh)", overflowY: "auto", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
          {error}
        </div>
      </StandardModal>
    </div>
  </BuiltinResourcePresentationProvider>;
}

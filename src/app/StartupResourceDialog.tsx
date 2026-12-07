import { StandardModal } from "../components/StandardModal";
import { OriginalButton } from "../components/OriginalUi";
import { BuiltinResourcePresentationProvider } from "../resources/applicationResourceContext";
import { listApplicationBuiltinImages } from "../resources/builtin/builtinResourceCatalog";

const urls = new Map(listApplicationBuiltinImages().map(entry => [entry.slot, entry.url]));

/** Use the shared original dialog, with packaged artwork even if storage bootstrap failed. */
export default function StartupResourceDialog({ error, onRetry, title }: {
  error: string; onRetry(): void; title?: string;
}) {
  return <BuiltinResourcePresentationProvider urls={urls}>
    <div style={{ position: "fixed", inset: 0, zIndex: 10002 }}>
      <StandardModal open title={title ?? "启动加载失败"} hideCloseAction
        actions={<OriginalButton tone="pink" onClick={onRetry}>重试</OriginalButton>}>
        <div style={{ maxHeight: "min(320px, 40vh)", overflowY: "auto", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
          {error}
        </div>
      </StandardModal>
    </div>
  </BuiltinResourcePresentationProvider>;
}

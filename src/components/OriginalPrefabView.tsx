import { Fragment, memo, createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { OriginalSprite } from "./OriginalUi";
import { originalSurfaceRow } from "./useOriginalSurface";
import { originalSpriteDrawingRect, originalUiRound, ORIGINAL_PROGRESS_HIDE_THRESHOLD } from "./originalSpriteGeometry";
import { useOriginalFontRevision } from "./useOriginalFontRevision";
import { useHorizontalTextScroll } from "./useHorizontalTextScroll";
import { originalLabelTextShadow } from "./originalLabelEffects";
import { originalLabelBaseline, originalLabelFirstBaseline } from "./text/originalLabelMetrics";
import { useOriginalButtonAction } from "./useOriginalButtonAction";
import { useOriginalUiSound } from "./OriginalUiSound";
import { moveOriginalOptionFocus } from "./originalOptionKeyboard";
import { OriginalPrefabModel, originalAtlasFor, originalRef, ORIGINAL_PREFABS, ORIGINAL_WORDING,
  type OriginalComponent, type OriginalData } from "./originalPrefabModel";
import "./OriginalPrefab.css";

export const OriginalPageVisible = createContext(true);
export const OriginalPageExiting = createContext(false);

export interface OriginalButtonBinding { action?: () => void; disabled?: boolean; label?: string; selected?: boolean; navigationIndex?: number; role?: "tab" | "radio" | "checkbox" }
export interface OriginalRadioBinding {
  index: number; onChange?: (index: number) => void; disabled?: boolean;
  disabledOptions?: readonly number[];
  labelWidth?: number; labelHeight?: number; renderOption?: (index: number) => ReactNode;
  fontSize?: number; labelSpacingX?: number; maxLineCount?: number; labelOffset?: { x: number; y: number };
  optionLayouts?: Readonly<Record<number, { labelWidth?: number; labelHeight?: number; offsetX?: number; labelOffset?: { x: number; y: number };
    fontSize?: number; labelSpacingX?: number; labelSpacingY?: number }>>;
  labelNaturalSize?: { width: boolean; height: boolean };
}
export interface OriginalSliderBinding {
  value: number; onChange?: (value: number) => void; label: string;
}
export interface OriginalViewBindings {
  buttons?: Readonly<Record<number, OriginalButtonBinding | undefined>>;
  radios?: Readonly<Record<number, OriginalRadioBinding | undefined>>;
  sliders?: Readonly<Record<number, OriginalSliderBinding>>;
  checkboxes?: Readonly<Record<number, { checked: boolean; disabled?: boolean; label?: string; onChange?: (value: boolean) => void }>>;
  textures?: Readonly<Record<number, ReactNode>>;
  omit?: ReadonlySet<number>;
  beforeClick?: (type: number) => void;
  labelMeasurements?: Readonly<Record<number, (width: number) => void>>;
  labelNaturalSizes?: Readonly<Record<number, { width: boolean; height: boolean }>>;
  horizontalScrollLabels?: ReadonlySet<number>;
  fontFamilies?: Readonly<Record<number, string | undefined>>;
}
const color = (value: OriginalData) => `rgba(${value.r * 255},${value.g * 255},${value.b * 255},${value.a})`;
const rectStyle = (model: OriginalPrefabModel, component: OriginalComponent): CSSProperties => {
  const box = model.rect(component);
  return { position: "absolute", left: box.x, top: box.y, width: box.width, height: box.height,
    zIndex: component.data.mDepth ?? 0, boxSizing: "border-box" };
};

function SpriteViewInner({ model, component, tint }: { model: OriginalPrefabModel; component: OriginalComponent; tint?: OriginalData }) {
  const data = component.data, box = model.rect(component), rgba = tint ?? data.mColor;
  if (!data.mSpriteName || !originalRef(data.mAtlas) || box.width === 0 || box.height === 0) return null;
  const atlas = originalAtlasFor(component), transform = model.transform(component.node);
  const flipX = box.flipX !== (data.mFlip === 1 || data.mFlip === 3);
  const flipY = box.flipY !== (data.mFlip === 2 || data.mFlip === 3);
  const drawingBox = originalSpriteDrawingRect(box, originalSurfaceRow(atlas, data.mSpriteName),
    data.mType, transform.scaleX, transform.scaleY, data.mFlip === 1 || data.mFlip === 3,
    data.mFlip === 2 || data.mFlip === 3, data.mDrawRegion);
  if (drawingBox.width <= 0 || drawingBox.height <= 0) return null;
  const filled = originalRef(data.mAtlas) === 1809 || originalRef(data.mAtlas) === 1533;
  const grayscale = rgba.r === rgba.g && rgba.g === rgba.b;
  const filter = grayscale && rgba.r === 0 ? "brightness(0)"
    : filled && grayscale ? `brightness(0) invert(1) brightness(${rgba.r})`
      : grayscale && rgba.r !== 1 ? `brightness(${rgba.r})` : undefined;
  // A coloured tint is painted into the sprite's canvas (filled atlases take the colour, others multiply it).
  const spriteTint = grayscale ? undefined : { r: rgba.r, g: rgba.g, b: rgba.b, fill: filled };
  return <>
    <OriginalSprite atlas={atlas} sprite={data.mSpriteName} spriteType={data.mType} fillCenter={data.centerType !== 0} scale={Math.abs(transform.scaleX)} scaleY={Math.abs(transform.scaleY)} tint={spriteTint}
    data-original-widget={component.id} style={{ ...rectStyle(model, component), left: 0, top: 0,
      width: drawingBox.width, height: drawingBox.height, opacity: rgba.a, filter,
      transform: model.spriteMatrix(component.node, drawingBox, flipX, flipY), transformOrigin: "0 0", pointerEvents: "none" }} />
  </>;
}

function richText(text: string, initial: string): ReactNode {
  const parts = text.split(/(\[(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8}|-)\])/g);
  const colors = [initial];
  return parts.map((part, index) => {
    if (/^\[[0-9A-Fa-f]{6,8}\]$/.test(part)) { colors.push(`#${part.slice(1, -1)}`); return null; }
    if (part === "[-]") { if (colors.length > 1) colors.pop(); return null; }
    return <span key={index} style={{ color: colors[colors.length - 1] }}>{part}</span>;
  });
}
let labelMetricsContext: CanvasRenderingContext2D | null = null;

function LabelViewInner({ model, component, fontRevision, onMeasured, naturalSize, horizontalScroll = false, fontFamily }: { model: OriginalPrefabModel;
  component: OriginalComponent; fontRevision: number; onMeasured?: (width: number) => void;
  naturalSize?: { width: boolean; height: boolean }; horizontalScroll?: boolean; fontFamily?: string }) {
  const label = useRef<HTMLSpanElement>(null);
  useHorizontalTextScroll(label, undefined, horizontalScroll);
  const visible = useContext(OriginalPageVisible);
  const data = component.data, text = model.text(component), transform = model.transform(component.node);
  const textColor = color(data.mColor), scale = Math.abs(transform.scaleY);
  const box = model.rect(component), fontSize = data.mFontSize * scale;
  const spacingX = (data.mUseFloatSpacing ? data.mFloatSpacingX : data.mSpacingX ?? 0) * Math.abs(transform.scaleX);
  const spacingY = (data.mUseFloatSpacing ? data.mFloatSpacingY : data.mSpacingY ?? 0) * scale;
  useLayoutEffect(() => {
    const element = label.current, content = element?.firstElementChild;
    if (!visible || !element || !element.getClientRects().length || !(content instanceof HTMLElement) || box.width <= 0 || box.height <= 0) return;
    content.style.transform = "none";
    element.style.fontSize = `${fontSize}px`; element.style.lineHeight = `${fontSize + spacingY}px`;
    let widthLimit = box.width, heightLimit = box.height;
    if (naturalSize?.width || naturalSize?.height) {
      // Reverse ce9f2695: changing maxLineCount in ShrinkContent invokes
      // MakePixelPerfect, expanding dimensions before normal text fitting.
      element.style.fontSize = `${fontSize}px`; element.style.lineHeight = `${fontSize + spacingY}px`;
      const previous = content.getAttribute("style");
      Object.assign(content.style, { width: "max-content", maxWidth: "none", flexShrink: "0", whiteSpace: "pre" });
      const measured = getComputedStyle(content);
      const evenSize = (pixels: number, axisScale: number) => {
        const size = Math.max(2, originalUiRound(pixels / axisScale));
        return (size + size % 2) * axisScale;
      };
      if (naturalSize.width) widthLimit = Math.max(widthLimit, evenSize(Number.parseFloat(measured.width), Math.abs(transform.scaleX)));
      if (naturalSize.height) heightLimit = Math.max(heightLimit, evenSize(Number.parseFloat(measured.height), scale));
      if (previous === null) content.removeAttribute("style"); else content.setAttribute("style", previous);
    }
    element.style.width = `${widthLimit}px`; element.style.height = `${heightLimit}px`;
    element.style.left = `${box.x - (widthLimit - box.width) * (data.mPivot % 3) / 2}px`;
    element.style.top = `${box.y - (heightLimit - box.height) * Math.floor(data.mPivot / 3) / 2}px`;
    // ShrinkContent applies to every authored line limit, including unlimited wrapping.
    // Measure used CSS dimensions, independent of the dialog opening transform.
    // Reverse b8260bb7: UILabel.ProcessText retries ShrinkContent at size - 2.
    for (let size = data.mFontSize; !horizontalScroll && data.mOverflow === 0 && size >= 1; size -= 2) {
      const pixels = size * scale, lineHeight = pixels + spacingY;
      element.style.fontSize = `${pixels}px`; element.style.lineHeight = `${lineHeight}px`;
      const measured = getComputedStyle(content);
      const width = Number.parseFloat(measured.width), height = Number.parseFloat(measured.height);
      // scrollWidth/Height round to whole CSS pixels. A 20.8px single line becomes
      // 21px and would incorrectly fail the one-line limit. Keep host subpixel layout.
      const tolerance = 1 / 64;
      if (width <= widthLimit + tolerance && height <= heightLimit + tolerance &&
        (data.mMaxLineCount === 0 || height <= lineHeight * data.mMaxLineCount + tolerance)) break;
    }
    const measured = getComputedStyle(content);
    const printedWidth = Number.parseFloat(measured.width);
    const marker = content.firstElementChild;
    if (marker instanceof HTMLElement) {
      labelMetricsContext ??= document.createElement("canvas").getContext("2d");
      if (labelMetricsContext) {
        const sourceFontSize = Number.parseFloat(measured.fontSize) / scale;
        const sourceSpacingY = spacingY / scale;
        labelMetricsContext.font = `${measured.fontStyle} ${measured.fontWeight} ${sourceFontSize}px ${measured.fontFamily}`;
        const lineCount = Math.max(1, Math.round(Number.parseFloat(measured.height) / Number.parseFloat(measured.lineHeight)));
        const pivotY = Math.floor(data.mPivot / 3) / 2;
        const wantedBaseline = originalLabelFirstBaseline(originalLabelBaseline(labelMetricsContext, sourceFontSize),
          sourceFontSize, lineCount, sourceSpacingY, pivotY);
        // The zero-size inline marker reports the browser's actual alphabetic
        // baseline in layout coordinates, unaffected by the window animation.
        // UILabel.ApplyOffset uses printed height; widget height cancels at its pivot.
        content.style.transform = `translateY(${heightLimit * pivotY + wantedBaseline * scale - marker.offsetTop}px)`;
      }
    }
    if (Number.isFinite(printedWidth)) onMeasured?.(printedWidth);
  }, [visible, fontRevision, text, box.x, box.y, box.width, box.height, fontSize, scale, transform.scaleX, spacingX, spacingY, data.mFontSize, data.mOverflow,
    data.mMaxLineCount, data.mFontStyle, data.mEncoding, data.mPivot, naturalSize?.width, naturalSize?.height, onMeasured, horizontalScroll, fontFamily]);
  useLayoutEffect(() => { if (horizontalScroll && label.current) label.current.scrollLeft = 0; }, [text, horizontalScroll]);
  const align = data.mAlignment === 1 ? "left" : data.mAlignment === 2 ? "center" : data.mAlignment === 3 ? "right"
    : data.mPivot % 3 === 0 ? "left" : data.mPivot % 3 === 2 ? "right" : "center";
  return <span ref={label} className={`original-prefab-label${horizontalScroll ? " original-prefab-label-horizontal" : ""}`}
    tabIndex={horizontalScroll ? 0 : undefined} data-original-widget={component.id} style={{ ...rectStyle(model, component),
    fontSize, alignItems: "flex-start",
    whiteSpace: horizontalScroll || data.mMaxLineCount === 1 ? "pre" : "pre-wrap", color: textColor, textAlign: align, justifyContent: horizontalScroll || align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center",
    fontFamily, fontWeight: data.mFontStyle === 1 ? 700 : 400, letterSpacing: spacingX,
    lineHeight: `${fontSize + spacingY}px`,
    textShadow: originalLabelTextShadow(data.mEffectStyle, data.mEffectDistance, data.mEffectColor,
      transform.scaleX, transform.scaleY, data.mColor.a),
    paintOrder: "stroke fill" }}><span style={horizontalScroll || data.mMaxLineCount === 1
      ? { position: "relative", maxWidth: "none", flexShrink: 0,
          marginLeft: horizontalScroll && align !== "left" ? "auto" : undefined,
          marginRight: horizontalScroll && align === "center" ? "auto" : undefined }
      : { position: "relative", overflowWrap: "anywhere" }}>
      <span aria-hidden="true" style={{ display: "inline-block", width: 0, height: 0, padding: 0, margin: 0, verticalAlign: "baseline" }} />
      {data.mEncoding ? richText(text, textColor) : text}</span></span>;
}
function ButtonViewInner({ model, component, binding, beforeClick }: { model: OriginalPrefabModel;
  component: OriginalComponent; binding?: OriginalButtonBinding; beforeClick?: (type: number) => void }) {
  const data = component.data, disabled = !binding?.action || !!binding.disabled;
  const sound = useOriginalUiSound();
  const { pressed, handlers } = useOriginalButtonAction(binding?.action, disabled, !!data.enableDoubleTap,
    data.longPressJudgementTime, () => (beforeClick ?? sound?.play)?.(data.clickSEType));
  const collider = model.componentAt(component.node, "BoxCollider2D");
  const content = model.components.get(originalRef(data.contentSprite));
  const hit = collider ?? content; if (!hit) return null;
  const state = disabled ? data.disableSpriteElement : pressed ? data.pressedSpriteElement : undefined;
  const cover = state && model.components.get(originalRef(state.widget));
  const label = binding?.label ?? [...model.components.values()].filter(item =>
    item.kind === "UILabel" && model.isWithin(item.node, component.node)).map(item => model.text(item)).join(" ");
  return <>
    {cover && <SpriteView model={model} component={cover} tint={state.color} />}
    <button {...handlers} type="button" className="original-button original-prefab-hit"
      data-original-button={component.id} data-original-option-index={binding?.navigationIndex} disabled={disabled} aria-label={label || model.nodes.get(component.node)?.name}
      onKeyDown={event => { handlers.onKeyDown?.(event); if (!event.defaultPrevented) moveOriginalOptionFocus(event, binding?.role); }}
      role={binding?.role} aria-selected={binding?.role === "tab" ? binding.selected : undefined}
      aria-checked={binding?.role === "radio" || binding?.role === "checkbox" ? binding.selected : undefined}
      tabIndex={(binding?.role === "radio" || binding?.role === "tab") && !binding.selected ? -1 : 0}
      style={{ ...rectStyle(model, hit), zIndex: 1000 }} />
  </>;
}
const RADIO_MODEL = new OriginalPrefabModel(ORIGINAL_PREFABS.staruiradiobutton!);
const RADIO_ROOT = RADIO_MODEL.prefab.nodes.find(node => node.parent === null)!;
function radioText(key: string): string {
  // Literal ON/OFF are also visible in the original runtime captures; no translated aliases.
  if (key === "word_on") return "ON";
  if (key === "word_off") return "OFF";
  return ORIGINAL_WORDING[key] ?? "";
}
type RadioGroupProps = { model: OriginalPrefabModel;
  component: OriginalComponent; binding?: OriginalRadioBinding; beforeClick?: (type: number) => void };
function radioStart(model: OriginalPrefabModel, component: OriginalComponent) {
  const startNode = [...model.nodes.values()].find(node => node.transformId === originalRef(component.data.startPosTransform));
  return startNode ? model.transform(startNode.id) : null;
}
function radioGroupSnapshot(model: OriginalPrefabModel, component: OriginalComponent, binding?: OriginalRadioBinding) {
  const data = component.data;
  return JSON.stringify([
    component.id, data.RawNameFlag, data.columnCount, data.widthMargin, data.heightMargin,
    data.radioButtonNameList, radioStart(model, component),
    binding && { ...binding, onChange: undefined, renderOption: undefined },
  ]);
}
function areRadioGroupPropsEqual(prev: RadioGroupProps, next: RadioGroupProps) {
  return prev.beforeClick === next.beforeClick
    && prev.binding?.onChange === next.binding?.onChange
    && prev.binding?.renderOption === next.binding?.renderOption
    && radioGroupSnapshot(prev.model, prev.component, prev.binding)
      === radioGroupSnapshot(next.model, next.component, next.binding);
}
function RadioGroupViewInner({ model, component, binding, beforeClick }: RadioGroupProps) {
  const [printedWidths, setPrintedWidths] = useState<Readonly<Record<number, number>>>({});
  const data = component.data;
  const start = radioStart(model, component);
  if (!start) return null;
  const labels = data.radioButtonNameList as string[];
  return <div role="radiogroup" data-original-radio={component.id}>
    {labels.map((key, index) => {
      const text = data.RawNameFlag ? key : radioText(key);
      const checked = binding?.index === index;
      const check = RADIO_MODEL.components.get(12)!;
      const label = RADIO_MODEL.components.get(14)!;
      const labelNode = RADIO_MODEL.nodes.get(label.node)!;
      const layout = binding?.optionLayouts?.[index];
      const labelOffset = layout?.labelOffset ?? binding?.labelOffset;
      const labelWidth = layout?.labelWidth ?? binding?.labelWidth ?? label.data.mWidth;
      const fontSize = layout?.fontSize ?? binding?.fontSize ?? label.data.mFontSize;
      const maxLineCount = binding?.maxLineCount ?? label.data.mMaxLineCount;
      // AdjustCollider consumes the same label's printed size, not a second font fitter.
      const printedWidth = printedWidths[index] ?? 0;
      const x = start.x + (index % data.columnCount * data.widthMargin + (layout?.offsetX ?? 0)) * start.scaleX;
      const y = start.y - Math.floor(index / data.columnCount) * data.heightMargin * Math.abs(start.scaleY);
      const radioWithCheck = new OriginalPrefabModel(RADIO_MODEL.prefab, {
        // Project into the owning panel. A transformed DOM wrapper would trap
        // all radio widget depths below the dialog frame's sibling z-index.
        nodes: { [RADIO_ROOT.id]: {
          x: x + RADIO_ROOT.position.x * start.scaleX, y: y + RADIO_ROOT.position.y * start.scaleY,
          scaleX: RADIO_ROOT.scale.x * start.scaleX, scaleY: RADIO_ROOT.scale.y * start.scaleY,
        }, [check.node]: { active: checked }, [label.node]: {
          x: labelNode.position.x + (labelOffset?.x ?? 0),
          y: labelNode.position.y + (labelOffset?.y ?? 0),
        } },
        components: {
          14: { mText: text, mWidth: labelWidth, mHeight: layout?.labelHeight ?? binding?.labelHeight ?? label.data.mHeight,
            mFontSize: fontSize, mMaxLineCount: maxLineCount,
            mSpacingX: layout?.labelSpacingX ?? binding?.labelSpacingX ?? label.data.mSpacingX,
            mSpacingY: layout?.labelSpacingY ?? label.data.mSpacingY },
          9: { m_Size: { x: printedWidth + 50, y: 50 }, m_Offset: { x: printedWidth / 2, y: 0 } },
        },
      });
      return <div key={index} style={{ display: "contents" }}>
        <OriginalPrefabView model={radioWithCheck} bindings={{ beforeClick,
          labelNaturalSizes: binding?.labelNaturalSize ? { 14: {
            width: binding.labelNaturalSize.width && layout?.labelWidth === undefined,
            height: binding.labelNaturalSize.height && layout?.labelHeight === undefined,
          } } : undefined,
          labelMeasurements: { 14: width => {
            const localWidth = start.scaleX === 0 ? 0 : width / Math.abs(start.scaleX);
            setPrintedWidths(previous => previous[index] === localWidth ? previous : { ...previous, [index]: localWidth });
          } }, buttons: {
          13: { label: text, selected: checked, navigationIndex: index, role: "radio", disabled: !binding?.onChange || !!binding.disabled || binding.disabledOptions?.includes(index),
            action: binding?.onChange ? () => binding.onChange?.(index) : undefined },
        } }} />
        {binding?.renderOption && <div className="original-prefab-origin" style={{ left: x, top: -y,
          transform: `scale(${start.scaleX},${start.scaleY})` }}>{binding.renderOption(index)}</div>}
      </div>;
    })}
  </div>;
}
function bindOriginalCheckboxes(source: OriginalPrefabModel, bindings: OriginalViewBindings) {
  if (!bindings.checkboxes) return { model: source, bindings };
  const components = { ...source.overrides.components }, nodes = { ...source.overrides.nodes };
  const buttons = { ...bindings.buttons };
  for (const [id, state] of Object.entries(bindings.checkboxes)) {
    const control = source.components.get(Number(id));
    if (!control || control.kind !== "StarUICheckBox") throw new Error(`Missing original checkbox ${id}.`);
    const check = source.components.get(originalRef(control.data.checkSprite))!;
    const cover = source.components.get(originalRef(control.data.grayoutCover))!;
    const button = originalRef(control.data.button), enabled = !!state.onChange && !state.disabled;
    components[check.id] = { ...components[check.id], m_Enabled: state.checked ? 1 : 0 };
    components[button] = { ...components[button], m_Enabled: 1 };
    nodes[cover.node] = { ...nodes[cover.node], active: !enabled };
    const label = source.components.get(originalRef(control.data.label));
    buttons[button] = { role: "checkbox", selected: state.checked, disabled: !enabled,
      label: state.label ?? (label ? source.text(label) : undefined), action: state.onChange ? () => state.onChange?.(!state.checked) : undefined };
  }
  return { model: new OriginalPrefabModel(source.prefab, { components, nodes }), bindings: { ...bindings, buttons } };
}

function OriginalPrefabViewInner({ model: source, root, bindings: initialBindings = {} }: {
  model: OriginalPrefabModel; root?: number; bindings?: OriginalViewBindings;
}) {
  const fontRevision = useOriginalFontRevision();
  const { model, bindings } = useMemo(() => bindOriginalCheckboxes(source, initialBindings), [source, initialBindings]);
  const components = useMemo(() => [...model.components.values()].filter(component =>
    (root === undefined || model.isWithin(component.node, root)) && model.isActive(component.node) &&
    component.data.m_Enabled !== 0 && !bindings.omit?.has(component.id)), [model, root, bindings.omit]);
  const covers = new Set([...model.components.values()].filter(item => item.kind === "StarUIButton").flatMap(item =>
    [originalRef(item.data.pressedSpriteElement?.widget), originalRef(item.data.disableSpriteElement?.widget)]));
  const sliderParts = new Set<number>();
  for (const component of components) {
    if (component.kind !== "UISlider" || !bindings.sliders?.[component.id]) continue;
    sliderParts.add(originalRef(component.data.mFG));
    const thumb = [...model.nodes.values()].find(node => node.transformId === originalRef(component.data.thumb));
    if (thumb) for (const child of model.components.values()) if (child.kind === "UISprite" && model.isWithin(child.node, thumb.id)) sliderParts.add(child.id);
  }
  return <>
    {components.map(component => {
      if (covers.has(component.id) || sliderParts.has(component.id)) return null;
      switch (component.kind) {
        case "UISprite": return bindings.textures?.[component.id] !== undefined
          ? <div key={component.id} style={{ ...rectStyle(model, component), pointerEvents: "none" }}>{bindings.textures[component.id]}</div>
          : <SpriteView key={component.id} model={model} component={component} />;
        case "UILabel": return <LabelView key={component.id} model={model} component={component} fontRevision={fontRevision}
          onMeasured={bindings.labelMeasurements?.[component.id]} naturalSize={bindings.labelNaturalSizes?.[component.id]}
          horizontalScroll={bindings.horizontalScrollLabels?.has(component.id)} fontFamily={bindings.fontFamilies?.[component.id]} />;
        case "UITexture": return bindings.textures?.[component.id] === undefined ? null :
          <div key={component.id} style={rectStyle(model, component)}>{bindings.textures[component.id]}</div>;
        case "StarUIButton": return <ButtonView key={component.id} model={model} component={component}
          binding={bindings.buttons?.[component.id]} beforeClick={bindings.beforeClick} />;
        case "UISlider": return bindings.sliders?.[component.id] ? <SliderView key={component.id} model={model} component={component} binding={bindings.sliders[component.id]!} /> : null;
        case "StarUIRadioButtonManager": return <RadioGroupView key={component.id} model={model} component={component}
          binding={bindings.radios?.[component.id]} beforeClick={bindings.beforeClick} />;
        default: return null;
      }
    })}
  </>;
}
function SliderView({ model, component, binding }: { model: OriginalPrefabModel; component: OriginalComponent;
  binding: OriginalSliderBinding }) {
  const pointer = useRef<{ id: number; offset: number } | null>(null);
  const foreground = model.components.get(originalRef(component.data.mFG))!;
  const thumb = [...model.nodes.values()].find(node => node.transformId === originalRef(component.data.thumb))!;
  const track = model.rect(foreground), own = model.transform(foreground.node);
  const parent = thumb.parent === null ? { x: 0, y: 0, scaleX: 1, scaleY: 1 } : model.transform(thumb.parent);
  const atlas = originalSurfaceRow(originalAtlasFor(foreground), foreground.data.mSpriteName);
  const fraction = binding.value / 100;
  const left = track.x + (track.flipX ? atlas.borderRight : atlas.borderLeft) * Math.abs(own.scaleX);
  const right = track.x + track.width - (track.flipX ? atlas.borderLeft : atlas.borderRight) * Math.abs(own.scaleX);
  const centerY = track.y + track.height / 2;
  const view = new OriginalPrefabModel(model.prefab, { ...model.overrides,
    nodes: { ...model.overrides.nodes, [thumb.id]: { ...model.overrides.nodes?.[thumb.id],
      x: originalUiRound((left + (right - left) * fraction - parent.x) / parent.scaleX),
      y: originalUiRound((-centerY - parent.y) / parent.scaleY) } },
    components: { ...model.overrides.components, [foreground.id]: { ...foreground.data,
      mDrawRegion: { x: 0, y: 0, z: fraction, w: 1 } } },
  });
  const thumbCollider = view.componentAt(thumb.id, "BoxCollider2D");
  const thumbWidget = [...view.components.values()].find(item => item.kind === "UISprite" && item.node === thumb.id)!;
  const thumbHit = view.rect(thumbCollider ?? thumbWidget);
  const normalized = (clientX: number, element: HTMLDivElement) => {
    const bounds = element.getBoundingClientRect();
    return bounds.width > 0 ? (clientX - bounds.left) / bounds.width : fraction;
  };
  const setValue = (value: number) => binding.onChange?.(Math.fround(Math.min(1, Math.max(0, value))) * 100);
  return <>
    {fraction >= ORIGINAL_PROGRESS_HIDE_THRESHOLD &&
      <SpriteView model={view} component={view.components.get(foreground.id)!} />}
    {[...view.components.values()].filter(item => item.kind === "UISprite" && view.isWithin(item.node, thumb.id))
      .map(item => <Fragment key={item.id}>
        <SpriteView model={view} component={item} />
        {!binding.onChange && <SpriteView model={view} component={item} tint={{ r: 0, g: 0, b: 0, a: 0.5 }} />}
      </Fragment>)}
    <div className="original-prefab-slider-hit" role="slider" tabIndex={binding.onChange ? 0 : -1}
      aria-disabled={!binding.onChange} aria-label={binding.label}
      data-original-slider={component.id} aria-valuemin={0} aria-valuemax={100} aria-valuenow={binding.value}
      aria-orientation="horizontal" style={{ left: track.x, top: track.y, width: track.width, height: track.height }}
      onPointerDown={event => {
        if (!binding.onChange || event.button !== 0 || pointer.current !== null) return;
        event.preventDefault();
        const position = normalized(event.clientX, event.currentTarget);
        const grabbedThumb = event.target instanceof Element && !!event.target.closest('[data-original-slider-thumb]');
        pointer.current = { id: event.pointerId, offset: grabbedThumb ? fraction - position : 0 };
        event.currentTarget.setPointerCapture(event.pointerId);
        if (!grabbedThumb) setValue(position);
      }}
      onPointerMove={event => {
        if (pointer.current?.id === event.pointerId)
          setValue(normalized(event.clientX, event.currentTarget) + pointer.current.offset);
      }}
      onPointerUp={event => { if (pointer.current?.id === event.pointerId) pointer.current = null; }}
      onPointerCancel={() => { pointer.current = null; }} onLostPointerCapture={() => { pointer.current = null; }}
      onKeyDown={event => {
        const value = event.key === "Home" ? 0 : event.key === "End" ? 100
          : event.key === "ArrowRight" || event.key === "ArrowUp" ? binding.value + 1
            : event.key === "ArrowLeft" || event.key === "ArrowDown" ? binding.value - 1 : null;
        if (value !== null && binding.onChange) { event.preventDefault(); binding.onChange(Math.min(100, Math.max(0, value))); }
      }}>
      <span data-original-slider-thumb={component.id} aria-hidden="true" style={{ position: "absolute",
        left: thumbHit.x - track.x, top: thumbHit.y - track.y, width: thumbHit.width, height: thumbHit.height }} />
    </div>
  </>;
}

const SpriteView = memo(SpriteViewInner);
const LabelView = memo(LabelViewInner);
const ButtonView = memo(ButtonViewInner);
const RadioGroupView = memo(RadioGroupViewInner, areRadioGroupPropsEqual);
export const OriginalPrefabView = memo(OriginalPrefabViewInner);

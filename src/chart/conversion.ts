import { isRecord } from "../isRecord";
import { UserFacingError } from "../services/userFacingError";
import type {
  BestdoriV2ChartJson,
  BestdoriV2ChartJsonBpmItem,
  BestdoriV2ChartJsonDirectionalNote,
  BestdoriV2ChartJsonItem,
  BestdoriV2ChartJsonLongItem,
  BestdoriV2ChartJsonSingleNote,
  BestdoriV2ChartJsonSlideConnection,
  BestdoriV2ChartJsonSlideItem,
} from "./bestdori-v2";
import { GARUPA_HEADER_HABAHIRO, GARUPA_SYSTEM_LANE_CHANGE, isGarupaLongSlideShape } from "./garupa";
import type {
  GarupaChartJson,
  GarupaChartJsonBpmItem,
  GarupaChartJsonDirection,
  GarupaChartJsonDirectionalNote,
  GarupaChartJsonItem,
  GarupaChartJsonSimpleNote,
  GarupaChartJsonSimpleNoteType,
  GarupaChartJsonSlideConnection,
  GarupaChartJsonSlideItem,
  GarupaChartJsonTopLevelNote,
} from "./garupa";

export interface ChartFormatConversionOptions {
  readonly normalizeBpmAtZero?: boolean;
}

const BEAT_ZERO_EPSILON = 1e-9;

/** A chart JSON label ("item[3].connections[0].beat") as the item, and its node, counted from 1, for validation messages. */
export function describeJsonItem(label: string): string {
  const match = /^item\[(\d+)\](?:\.connections\[(\d+)\])?/.exec(label);
  if (match === null) return label;
  const node = match[2] === undefined ? "" : `滑条中的第 ${Number(match[2]) + 1} 个节点`;
  return `第 ${Number(match[1]) + 1} 项${node}`;
}

function parseFiniteNumber(value: unknown, label: string): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    const field = /\.(\w+)$/.exec(label)?.[1];
    throw new UserFacingError(`${describeJsonItem(label)}的「${field ?? label}」必须是有效数字。`);
  }
  return numeric;
}

function parseBooleanFlag(value: unknown): boolean {
  return value === true;
}

function parseDirection(value: unknown, label: string): GarupaChartJsonDirection {
  if (value === "Left" || value === "Right") {
    return value;
  }
  throw new UserFacingError(`${describeJsonItem(label)}的方向必须为 Left 或 Right。`);
}

function parsePositiveInteger(value: unknown, label: string): number {
  const numeric = parseFiniteNumber(value, label);
  if (!Number.isInteger(numeric) || numeric < 1) {
    throw new UserFacingError(`${describeJsonItem(label)}的宽度必须是正整数。`);
  }
  return numeric;
}

function parseTimingGroup(value: unknown, label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    // "#0" names the global group, as the number 0 does.
    if (trimmed.length === 0 || trimmed === "#Global" || trimmed === "#0") {
      return undefined;
    }
    if (/^#[A-Za-z0-9 -]+$/.test(trimmed)) {
      return trimmed;
    }
    throw new UserFacingError(`${describeJsonItem(label)}的时间组编号无效。`);
  }
  const numeric = parseFiniteNumber(value, label);
  const normalized = Math.max(0, Math.round(numeric));
  return normalized === 0 ? undefined : `#${normalized}`;
}

function shiftAndClampBeat(beat: number, offset: number): number {
  const shifted = beat - offset;
  return shifted <= BEAT_ZERO_EPSILON ? 0 : shifted;
}

function findMinBpmBeatFromGarupa(items: GarupaChartJson): number {
  const bpmItems = items.filter((item): item is GarupaChartJsonBpmItem => item.type === "BPM");
  if (bpmItems.length === 0) {
    throw new UserFacingError("谱面至少需要包含一个 BPM 事件。");
  }
  return bpmItems.reduce((minBeat, item) => Math.min(minBeat, item.beat), bpmItems[0].beat);
}

function findMinBpmBeatFromBestdori(items: BestdoriV2ChartJson): number {
  const bpmItems = items.filter((item): item is BestdoriV2ChartJsonBpmItem => item.type === "BPM");
  if (bpmItems.length === 0) {
    throw new UserFacingError("谱面至少需要包含一个 BPM 事件。");
  }
  return bpmItems.reduce((minBeat, item) => Math.min(minBeat, item.beat), bpmItems[0].beat);
}

function normalizeGarupaBpmAtZero(items: GarupaChartJson): GarupaChartJson {
  const minBpmBeat = findMinBpmBeatFromGarupa(items);
  if (Math.abs(minBpmBeat) <= BEAT_ZERO_EPSILON) {
    return items.map((item) => {
      if (item.type === "Slide") {
        return {
          type: "Slide",
          connections: item.connections.map((connection) => ({ ...connection })),
          ...(item.long === true ? { long: true as const } : {}),
          ...(item.timingGroup === undefined ? {} : { timingGroup: item.timingGroup }),
        };
      }
      return { ...item };
    });
  }

  return items.map((item) => {
    if (item.type === "Slide") {
      const connections = item.connections.map((connection) => ({
        ...connection,
        beat: shiftAndClampBeat(connection.beat, minBpmBeat),
      }));
      return {
        type: "Slide",
        connections,
        // Clamping both nodes to beat zero leaves no Long shape to flag.
        ...(item.long === true && isGarupaLongSlideShape({ connections }) ? { long: true as const } : {}),
        ...(item.timingGroup === undefined ? {} : { timingGroup: item.timingGroup }),
      };
    }
    if (item.type === "Header") {
      return { ...item };
    }
    return {
      ...item,
      beat: shiftAndClampBeat(item.beat, minBpmBeat),
    };
  });
}

function normalizeBestdoriBpmAtZero(items: BestdoriV2ChartJson): BestdoriV2ChartJson {
  const minBpmBeat = findMinBpmBeatFromBestdori(items);
  if (Math.abs(minBpmBeat) <= BEAT_ZERO_EPSILON) {
    return items.map((item) => {
      if (item.type === "Slide" || item.type === "Long") {
        return {
          type: item.type,
          connections: item.connections.map((connection) => ({ ...connection })),
        } as BestdoriV2ChartJsonSlideItem | BestdoriV2ChartJsonLongItem;
      }
      return { ...item };
    });
  }

  return items.map((item) => {
    if (item.type === "Slide" || item.type === "Long") {
      return {
        type: item.type,
        connections: item.connections.map((connection) => ({
          ...connection,
          beat: shiftAndClampBeat(connection.beat, minBpmBeat),
        })),
      } as BestdoriV2ChartJsonSlideItem | BestdoriV2ChartJsonLongItem;
    }
    return {
      ...item,
      beat: shiftAndClampBeat(item.beat, minBpmBeat),
    };
  });
}

function parseGarupaSimpleNote<T extends GarupaChartJsonSimpleNoteType>(
  source: Record<string, unknown>,
  label: string,
  type: T,
): Omit<GarupaChartJsonSimpleNote, "type"> & { readonly type: T } {
  const width =
    source.width === undefined
      ? 1
      : parsePositiveInteger(source.width, `${label}.width`);
  const timingGroup = parseTimingGroup(source.timingGroup, `${label}.timingGroup`);
  return {
    type,
    beat: parseFiniteNumber(source.beat, `${label}.beat`),
    lane: parseFiniteNumber(source.lane, `${label}.lane`),
    width,
    ...(timingGroup === undefined ? {} : { timingGroup }),
  };
}

function parseGarupaDirectionalNote(
  source: Record<string, unknown>,
  label: string,
): GarupaChartJsonDirectionalNote {
  const timingGroup = parseTimingGroup(source.timingGroup, `${label}.timingGroup`);
  return {
    type: "Directional",
    beat: parseFiniteNumber(source.beat, `${label}.beat`),
    lane: parseFiniteNumber(source.lane, `${label}.lane`),
    width: parsePositiveInteger(source.width, `${label}.width`),
    direction: parseDirection(source.direction, `${label}.direction`),
    ...(timingGroup === undefined ? {} : { timingGroup }),
  };
}

export function parseGarupaChartJson(input: unknown): GarupaChartJson {
  if (!Array.isArray(input)) {
    throw new UserFacingError("谱面文件格式无效：最外层必须是数组。");
  }

  const items: GarupaChartJsonItem[] = [];

  input.forEach((rawItem, itemIndex) => {
    if (!isRecord(rawItem)) {
      throw new UserFacingError(`谱面第 ${itemIndex + 1} 项格式无效，必须是对象。`);
    }

    const rawType = rawItem.type;
    if (typeof rawType !== "string") {
      throw new UserFacingError(`谱面第 ${itemIndex + 1} 项缺少音符类型（type）。`);
    }

    const label = `item[${itemIndex}]`;
    if (rawType === "BPM") {
      items.push({
        type: "BPM",
        beat: parseFiniteNumber(rawItem.beat, `${label}.beat`),
        value: parseFiniteNumber(rawItem.value, `${label}.value`),
      });
      return;
    }

    if (rawType === "SV") {
      const timingGroup = parseTimingGroup(rawItem.timingGroup, `${label}.timingGroup`);
      items.push({
        type: "SV",
        beat: parseFiniteNumber(rawItem.beat, `${label}.beat`),
        value: parseFiniteNumber(rawItem.value, `${label}.value`),
        ...(timingGroup === undefined ? {} : { timingGroup }),
      });
      return;
    }

    if (rawType === "Slide") {
      const rawConnections = rawItem.connections;
      if (!Array.isArray(rawConnections)) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}滑条的节点列表必须是数组。`);
      }
      if (rawConnections.length < 2) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}滑条至少需要 2 个节点。`);
      }

      const connections: GarupaChartJsonSlideConnection[] = rawConnections.map((rawConnection, connectionIndex) => {
        if (!isRecord(rawConnection)) {
          throw new UserFacingError(`谱面${describeJsonItem(`${label}.connections[${connectionIndex}]`)}格式无效，必须是对象。`);
        }
        const connectionLabel = `${label}.connections[${connectionIndex}]`;
        const connectionType = rawConnection.type;
        if (connectionType === "Single" || connectionType === "Flick" || connectionType === "Skill" || connectionType === "Hidden") {
          return parseGarupaSimpleNote(rawConnection, connectionLabel, connectionType);
        }
        if (connectionType === "Directional") {
          return parseGarupaDirectionalNote(rawConnection, connectionLabel);
        }
        throw new UserFacingError(`谱面${describeJsonItem(connectionLabel)}包含不支持的音符类型：${String(connectionType)}。`);
      });

      if (rawItem.long !== undefined && rawItem.long !== true) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}的 long 字段只能为 true。`);
      }
      if (rawItem.long === true && !isGarupaLongSlideShape({ connections })) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}长押格式无效：需要首尾两个节点且尾节点在头节点之后。`);
      }
      const timingGroup = parseTimingGroup(rawItem.timingGroup, `${label}.timingGroup`);
      items.push({
        type: "Slide",
        connections,
        ...(rawItem.long === true ? { long: true as const } : {}),
        ...(timingGroup === undefined ? {} : { timingGroup }),
      });
      return;
    }

    if (rawType === "Header") {
      if (rawItem.beat !== undefined) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}的谱面头不能包含拍数。`);
      }
      if (rawItem.data !== GARUPA_HEADER_HABAHIRO) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}的谱面头内容无效：${String(rawItem.data)}。`);
      }
      items.push({ type: "Header", data: GARUPA_HEADER_HABAHIRO });
      return;
    }

    if (rawType === "System") {
      if (rawItem.data !== GARUPA_SYSTEM_LANE_CHANGE) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}的系统事件内容无效：${String(rawItem.data)}。`);
      }
      items.push({
        type: "System",
        beat: parseFiniteNumber(rawItem.beat, `${label}.beat`),
        data: GARUPA_SYSTEM_LANE_CHANGE,
      });
      return;
    }

    if (rawType === "Hidden") {
      throw new UserFacingError(`谱面${describeJsonItem(label)}有误：隐藏节点只能放在滑条连接中。`);
    }

    if (rawType === "Single" || rawType === "Flick" || rawType === "Skill") {
      items.push(parseGarupaSimpleNote(rawItem, label, rawType));
      return;
    }

    if (rawType === "Directional") {
      items.push(parseGarupaDirectionalNote(rawItem, label));
      return;
    }

    throw new UserFacingError(`谱面${describeJsonItem(label)}包含不支持的音符类型：${rawType}。`);
  });

  const bpmCount = items.filter((item) => item.type === "BPM").length;
  if (bpmCount === 0) {
    throw new UserFacingError("谱面至少需要包含一个 BPM 事件。");
  }
  validateGarupaChartHeaders(items);

  return items;
}

/** One HABAHIRO header at most; any lane change requires the header. */
export function validateGarupaChartHeaders(items: GarupaChartJson): void {
  const headerCount = items.filter((item) => item.type === "Header").length;
  const laneChangeCount = items.filter((item) => item.type === "System").length;
  if (headerCount > 1) {
    throw new UserFacingError(`谱面中最多只能包含一个 ${GARUPA_HEADER_HABAHIRO} 谱面头。`);
  }
  if (laneChangeCount > 0 && headerCount === 0) {
    throw new UserFacingError(`使用变轨事件前需要先添加 ${GARUPA_HEADER_HABAHIRO} 谱面头。`);
  }
}

export function parseBestdoriV2ChartJson(input: unknown): BestdoriV2ChartJson {
  if (!Array.isArray(input)) {
    throw new UserFacingError("谱面文件格式无效：最外层必须是数组。");
  }

  const items: BestdoriV2ChartJsonItem[] = [];

  input.forEach((rawItem, itemIndex) => {
    if (!isRecord(rawItem)) {
      throw new UserFacingError(`谱面第 ${itemIndex + 1} 项格式无效，必须是对象。`);
    }

    const rawType = rawItem.type;
    if (typeof rawType !== "string") {
      throw new UserFacingError(`谱面第 ${itemIndex + 1} 项缺少音符类型（type）。`);
    }

    const type = rawType.trim();
    const label = `item[${itemIndex}]`;
    if (type === "System") {
      return;
    }

    if (type === "BPM") {
      items.push({
        type: "BPM",
        beat: parseFiniteNumber(rawItem.beat, `${label}.beat`),
        bpm: parseFiniteNumber(rawItem.bpm, `${label}.bpm`),
      });
      return;
    }

    if (type === "Single") {
      const beat = parseFiniteNumber(rawItem.beat, `${label}.beat`);
      const lane = parseFiniteNumber(rawItem.lane, `${label}.lane`);
      const flick = parseBooleanFlag(rawItem.flick);
      const skill = parseBooleanFlag(rawItem.skill);
      items.push({
        type: "Single",
        beat,
        lane,
        ...(flick ? { flick: true } : {}),
        ...(skill ? { skill: true } : {}),
      });
      return;
    }

    if (type === "Directional") {
      items.push({
        type: "Directional",
        beat: parseFiniteNumber(rawItem.beat, `${label}.beat`),
        lane: parseFiniteNumber(rawItem.lane, `${label}.lane`),
        width: parsePositiveInteger(rawItem.width, `${label}.width`),
        direction: parseDirection(rawItem.direction, `${label}.direction`),
      });
      return;
    }

    if (type === "Slide" || type === "Long") {
      const rawConnections = rawItem.connections;
      if (!Array.isArray(rawConnections)) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}滑条的节点列表必须是数组。`);
      }
      if (rawConnections.length === 0) {
        throw new UserFacingError(`谱面${describeJsonItem(label)}滑条的节点列表不能为空。`);
      }
      const connections = rawConnections.map((rawConnection, connectionIndex) => {
        if (!isRecord(rawConnection)) {
          throw new UserFacingError(`谱面${describeJsonItem(`${label}.connections[${connectionIndex}]`)}格式无效，必须是对象。`);
        }
        const connectionLabel = `${label}.connections[${connectionIndex}]`;
        const beat = parseFiniteNumber(rawConnection.beat, `${connectionLabel}.beat`);
        const lane = parseFiniteNumber(rawConnection.lane, `${connectionLabel}.lane`);
        const hidden = parseBooleanFlag(rawConnection.hidden);
        const flick = parseBooleanFlag(rawConnection.flick);
        const skill = parseBooleanFlag(rawConnection.skill);
        return {
          beat,
          lane,
          ...(hidden ? { hidden: true } : {}),
          ...(flick ? { flick: true } : {}),
          ...(skill ? { skill: true } : {}),
        } as BestdoriV2ChartJsonSlideConnection;
      });
      items.push({
        type,
        connections,
      });
      return;
    }

    throw new UserFacingError(`谱面${describeJsonItem(label)}包含不支持的音符类型：${rawType}。`);
  });

  const bpmCount = items.filter((item) => item.type === "BPM").length;
  if (bpmCount === 0) {
    throw new UserFacingError("谱面至少需要包含一个 BPM 事件。");
  }

  return items;
}

function convertBestdoriSlideConnectionToGarupa(connection: BestdoriV2ChartJsonSlideConnection): GarupaChartJsonSimpleNote {
  if (connection.hidden === true) {
    return {
      type: "Hidden",
      beat: connection.beat,
      lane: connection.lane,
      width: 1,
    };
  }
  if (connection.skill === true) {
    return {
      type: "Skill",
      beat: connection.beat,
      lane: connection.lane,
      width: 1,
    };
  }
  if (connection.flick === true) {
    return {
      type: "Flick",
      beat: connection.beat,
      lane: connection.lane,
      width: 1,
    };
  }
  return {
    type: "Single",
    beat: connection.beat,
    lane: connection.lane,
    width: 1,
  };
}

/** `position`: the item's index in the source JSON, for messages. */
function convertBestdoriItemToGarupa(item: BestdoriV2ChartJsonItem, position: number): GarupaChartJsonItem | null {
  if (item.type === "BPM") {
    return {
      type: "BPM",
      beat: item.beat,
      value: item.bpm,
    };
  }

  if (item.type === "Directional") {
    return {
      type: "Directional",
      beat: item.beat,
      lane: item.lane,
      width: item.width,
      direction: item.direction,
    };
  }

  if (item.type === "Single") {
    if (item.skill === true) {
      return {
        type: "Skill",
        beat: item.beat,
        lane: item.lane,
        width: 1,
      };
    }
    if (item.flick === true) {
      return {
        type: "Flick",
        beat: item.beat,
        lane: item.lane,
        width: 1,
      };
    }
    return {
      type: "Single",
      beat: item.beat,
      lane: item.lane,
      width: 1,
    };
  }

  const connections = item.connections.map((connection) => convertBestdoriSlideConnectionToGarupa(connection));
  if (item.type === "Long") {
    if (!isGarupaLongSlideShape({ connections })) {
      throw new UserFacingError(`谱面第 ${position + 1} 项长押格式无效：需要首尾两个节点且尾节点在头节点之后。`);
    }
    return { type: "Slide", connections, long: true };
  }
  if (connections.length === 1) {
    const only = connections[0]!;
    return only.type === "Hidden" ? null : { ...only, type: only.type };
  }
  return { type: "Slide", connections };
}

function convertGarupaTopLevelToBestdori(item: GarupaChartJsonTopLevelNote): BestdoriV2ChartJsonSingleNote | BestdoriV2ChartJsonDirectionalNote {
  if (item.type === "Directional") {
    return {
      type: "Directional",
      beat: item.beat,
      lane: item.lane,
      width: item.width,
      direction: item.direction,
    };
  }
  if (item.type === "Flick") {
    return {
      type: "Single",
      beat: item.beat,
      lane: item.lane,
      flick: true,
    };
  }
  if (item.type === "Skill") {
    return {
      type: "Single",
      beat: item.beat,
      lane: item.lane,
      skill: true,
    };
  }
  return {
    type: "Single",
    beat: item.beat,
    lane: item.lane,
  };
}

function convertGarupaHeadOrTailVisibleToBestdori(
  note: Exclude<GarupaChartJsonSlideConnection, { type: "Hidden" }>,
  allowSkill: boolean,
  allowFlick: boolean,
): BestdoriV2ChartJsonSlideConnection {
  if (note.type === "Skill" && allowSkill) {
    return {
      beat: note.beat,
      lane: note.lane,
      skill: true,
    };
  }
  if (note.type === "Directional" && allowFlick) {
    return {
      beat: note.beat,
      lane: note.lane,
      flick: true,
    };
  }
  if (note.type === "Flick" && allowFlick) {
    return {
      beat: note.beat,
      lane: note.lane,
      flick: true,
    };
  }
  return {
    beat: note.beat,
    lane: note.lane,
  };
}

function convertGarupaSlideToBestdori(item: GarupaChartJsonSlideItem): BestdoriV2ChartJsonItem | null {
  if (item.long === true) {
    const [head, tail] = item.connections as readonly [
      Exclude<GarupaChartJsonSlideConnection, { type: "Hidden" }>,
      Exclude<GarupaChartJsonSlideConnection, { type: "Hidden" }>,
    ];
    return {
      type: "Long",
      connections: [
        convertGarupaHeadOrTailVisibleToBestdori(head, true, false),
        convertGarupaHeadOrTailVisibleToBestdori(tail, false, true),
      ],
    };
  }
  const original = item.connections;
  if (original.length === 0) {
    return null;
  }

  const visibleConnections = original.filter((connection) => connection.type !== "Hidden");
  if (visibleConnections.length === 0) {
    return null;
  }

  if (visibleConnections.length === 1) {
    const connection = visibleConnections[0];
    if (connection.type === "Skill") {
      return {
        type: "Single",
        beat: connection.beat,
        lane: connection.lane,
        skill: true,
      };
    }
    if (connection.type === "Flick") {
      return {
        type: "Single",
        beat: connection.beat,
        lane: connection.lane,
        flick: true,
      };
    }
    if (connection.type === "Directional") {
      return {
        type: "Single",
        beat: connection.beat,
        lane: connection.lane,
        flick: true,
      };
    }
    return {
      type: "Single",
      beat: connection.beat,
      lane: connection.lane,
    };
  }

  const connections = [...original].sort((left, right) => left.beat - right.beat);

  while (connections.length > 0 && connections[0]?.type === "Hidden") {
    connections.shift();
  }
  while (connections.length > 0 && connections[connections.length - 1]?.type === "Hidden") {
    connections.pop();
  }

  if (connections.length === 0) {
    return null;
  }

  const mappedConnections: BestdoriV2ChartJsonSlideConnection[] = connections.map((connection, index) => {
    if (connection.type === "Hidden") {
      return {
        beat: connection.beat,
        lane: connection.lane,
        hidden: true,
      };
    }

    const isHead = index === 0;
    const isTail = index === connections.length - 1;
    if (isHead) {
      return convertGarupaHeadOrTailVisibleToBestdori(connection, true, false);
    }
    if (isTail) {
      return convertGarupaHeadOrTailVisibleToBestdori(connection, false, true);
    }

    return {
      beat: connection.beat,
      lane: connection.lane,
    };
  });

  return {
    type: "Slide",
    connections: mappedConnections,
  };
}

export function convertBestdoriV2ToGarupaChartJson(
  input: unknown,
  options: ChartFormatConversionOptions = {},
): GarupaChartJson {
  const parsed = parseBestdoriV2ChartJson(input);
  // The parse drops System items; the others keep their place in the file for messages.
  const positions = (input as unknown[]).flatMap((raw, index) =>
    isRecord(raw) && typeof raw.type === "string" && raw.type.trim() === "System" ? [] : [index]);
  const converted = parsed.map((item, index) => convertBestdoriItemToGarupa(item, positions[index]!))
    .filter((item): item is GarupaChartJsonItem => item !== null);
  return options.normalizeBpmAtZero === false ? converted : normalizeGarupaBpmAtZero(converted);
}

export function convertGarupaChartJsonToBestdoriV2(
  input: unknown,
  options: ChartFormatConversionOptions = {},
): BestdoriV2ChartJson {
  const parsed = parseGarupaChartJson(input);

  const converted: BestdoriV2ChartJsonItem[] = [];
  for (const item of parsed) {
    if (item.type === "BPM") {
      converted.push({
        type: "BPM",
        beat: item.beat,
        bpm: item.value,
      });
      continue;
    }
    // Bestdori V2 has no SV, chart header or lane-change command.
    if (item.type === "SV" || item.type === "Header" || item.type === "System") {
      continue;
    }
    if (item.type === "Slide") {
      const mappedSlide = convertGarupaSlideToBestdori(item);
      if (mappedSlide) {
        converted.push(mappedSlide);
      }
      continue;
    }
    converted.push(convertGarupaTopLevelToBestdori(item));
  }

  return options.normalizeBpmAtZero === false ? converted : normalizeBestdoriBpmAtZero(converted);
}


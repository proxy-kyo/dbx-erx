import {
  type Diagram,
  type DetailLevel,
  type ViewState,
  type Position,
  type Relation,
  type Table,
  type Column,
  MAX_POSITION,
  visibleColumns,
  tableLabel,
  qualifiedTableLabel,
  notesFor,
  levels,
} from "./domain.ts";

export const CARD_WIDTH = 348;
export const HEADER_HEIGHT = 76;
export const ROW_HEIGHT = 32;
const GAP = 24;
const PAD = 24;
const ALIGNMENT_DISTANCE = 8;
const GUIDE_DURATION = 2000;
const axes = ["x", "y", "centerX", "centerY"] as const;
type Axis = (typeof axes)[number];
const coordinateFor = (card: Card, axis: Axis) =>
  axis === "x"
    ? card.x
    : axis === "y"
      ? card.y
      : axis === "centerX"
        ? card.x + CARD_WIDTH / 2
        : card.y + card.height / 2;

export interface CanvasOptions {
  diagram: Diagram;
  state: ViewState;
  overrides: Map<string, DetailLevel>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMove: (
    id: string,
    position: Position,
    alignedPositions: Record<string, Position>,
  ) => void;
  onOverride: (id: string, level: DetailLevel | null) => void;
  onLink: (source: FieldEndpoint, target: FieldEndpoint) => void;
  onUnlink: (id: string) => void;
}
export interface FieldEndpoint {
  table: string;
  column: string;
}
interface Card extends Position {
  table: Table;
  columns: Column[];
  height: number;
}
interface Edge {
  relation: Relation;
  path: string;
  lane: number;
  sy: number;
  ty: number;
}
interface AlignmentGuide {
  coordinate: number;
  reference: Card;
  expires: number;
  line: SVGLineElement;
  timer: number;
}

export function layoutDiagram(
  diagram: Diagram,
  state: ViewState,
  overrides: Map<string, DetailLevel>,
) {
  const tableIds = new Set(diagram.tables.map((table) => table.id));
  const relations = diagram.relations.filter(
    ({ sourceTable, targetTable }) =>
      tableIds.has(sourceTable) && tableIds.has(targetTable),
  );
  const cards = diagram.tables.map((table) => {
    const columns = visibleColumns(
      table,
      relations,
      overrides.get(table.id) ?? state.detailLevel,
    );
    const height = HEADER_HEIGHT + columns.length * ROW_HEIGHT;
    const position = Object.hasOwn(state.tablePositions, table.id)
      ? state.tablePositions[table.id]
      : undefined;
    return { table, columns, height, position };
  });
  const occupied = cards
    .flatMap(({ position, height }) =>
      position && position.x < PAD + CARD_WIDTH + GAP
        ? [{ y: position.y, height }]
        : [],
    )
    .sort((a, b) => a.y - b.y);
  let y = PAD;
  const placed = cards.map(({ table, columns, height, position }): Card => {
    if (position) return { table, columns, height, ...position };
    for (const { y: top, height: occupiedHeight } of occupied) {
      if (y + height + GAP <= top) break;
      y = Math.max(y, top + occupiedHeight + GAP);
    }
    const card = { table, columns, height, x: PAD, y };
    y += height + GAP;
    return card;
  });
  const expanded = new Set(
    placed.filter(
      ({ table }) => (overrides.get(table.id) ?? state.detailLevel) === "full",
    ),
  );
  if (expanded.size) spreadExpandedCards(placed, expanded);
  return { cards: placed, ...routeRelations(placed, relations) };
}

function spreadExpandedCards(cards: Card[], expanded: Set<Card>) {
  const settled: Card[] = [];
  for (const card of [...cards].sort((a, b) => a.y - b.y)) {
    const aligned = settled.filter(
      (other) => Math.abs(card.x - other.x) < CARD_WIDTH,
    );
    if (
      aligned.some(
        (other) =>
          (expanded.has(card) || expanded.has(other)) &&
          card.y < other.y + other.height &&
          card.y + card.height > other.y,
      )
    ) {
      for (const other of aligned) {
        if (card.y + card.height <= other.y) break;
        if (card.y < other.y + other.height)
          card.y = other.y + other.height + GAP;
      }
      expanded.add(card);
    }
    const next = settled.findIndex((other) => other.y > card.y);
    settled.splice(next < 0 ? settled.length : next, 0, card);
  }
}

export function organizedTablePositions(
  diagram: Diagram,
  state: ViewState,
  overrides: Map<string, DetailLevel>,
): Record<string, Position> {
  const { cards, edges } = layoutDiagram(diagram, state, overrides);
  interface TableNode {
    card: Card;
    neighbors: Set<TableNode>;
    connections: number;
  }
  const nodes = new Map<string, TableNode>(
    cards.map((card) => [
      card.table.id,
      { card, neighbors: new Set(), connections: 0 },
    ]),
  );
  for (const { relation } of edges) {
    const source = nodes.get(relation.sourceTable)!;
    const target = nodes.get(relation.targetTable)!;
    source.neighbors.add(target);
    target.neighbors.add(source);
    source.connections++;
    if (source !== target) target.connections++;
  }

  const positions = new Map<string, Position>();
  const related: TableNode[] = [];
  let isolatedTop = PAD;
  for (const node of nodes.values()) {
    if (node.connections) {
      related.push(node);
    } else {
      positions.set(node.card.table.id, { x: PAD, y: isolatedTop });
      isolatedTop += node.card.height + GAP;
    }
  }
  related.sort((a, b) => b.connections - a.connections);
  const columnStep = CARD_WIDTH + 3 * GAP;
  const relatedLeft = PAD + (positions.size ? columnStep : 0);
  const hasNeighbors = edges.some(
    ({ relation }) => relation.sourceTable !== relation.targetTable,
  );
  const centerX = relatedLeft + (hasNeighbors ? columnStep : 0);
  const visited = new Set<TableNode>();
  let groupTop = PAD;
  for (const hub of related) {
    if (visited.has(hub)) continue;
    const group = [hub];
    visited.add(hub);
    for (const node of group) {
      for (const neighbor of node.neighbors) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        group.push(neighbor);
      }
    }
    const left = { x: relatedLeft, cards: [] as Card[], height: 0 };
    const right = { x: centerX + columnStep, cards: [] as Card[], height: 0 };
    for (const { card } of group.slice(1)) {
      const side = left.height < right.height ? left : right;
      side.height += (side.cards.length ? GAP : 0) + card.height;
      side.cards.push(card);
    }
    const height = Math.max(hub.card.height, left.height, right.height);
    positions.set(hub.card.table.id, {
      x: centerX,
      y: groupTop + (height - hub.card.height) / 2,
    });
    for (const side of [left, right]) {
      let y = groupTop + (height - side.height) / 2;
      for (const card of side.cards) {
        positions.set(card.table.id, { x: side.x, y });
        y += card.height + GAP;
      }
    }
    groupTop += height + 3 * GAP;
  }
  return Object.fromEntries(positions);
}

function routeRelations(cards: Card[], relations: Relation[]) {
  const cardById = new Map(cards.map((card) => [card.table.id, card]));
  const anchor = (card: Card, column: string) => {
    const index = card.columns.findIndex((col) => col.name === column);
    return (
      card.y +
      (index < 0
        ? HEADER_HEIGHT / 2
        : HEADER_HEIGHT + (index + 0.5) * ROW_HEIGHT)
    );
  };
  let width = PAD + CARD_WIDTH + 64;
  let height = 160;
  for (const card of cards) {
    width = Math.max(width, card.x + CARD_WIDTH + PAD);
    height = Math.max(height, card.y + card.height + PAD);
  }
  const edges: Edge[] = [];
  for (const relation of relations) {
    const source = cardById.get(relation.sourceTable);
    const target = cardById.get(relation.targetTable);
    if (!source || !target) continue;
    const sourceRight = source.x + CARD_WIDTH;
    const targetRight = target.x + CARD_WIDTH;
    const sourceLeftOfTarget = sourceRight <= target.x;
    const targetLeftOfSource = targetRight <= source.x;
    const sx = targetLeftOfSource ? source.x : sourceRight;
    const tx = sourceLeftOfTarget ? target.x : targetRight;
    const facing = sourceLeftOfTarget || targetLeftOfSource;
    const lane = facing
      ? (sx + tx) / 2
      : Math.max(sx, tx) + 32 + edges.length * 14;
    const sy = anchor(source, relation.sourceColumn);
    let ty = anchor(target, relation.targetColumn);
    if (sy === ty && !facing) ty += 12;
    const path = `M ${sx} ${sy} H ${lane} V ${ty} H ${tx}`;
    width = Math.max(width, lane + PAD);
    edges.push({ relation, path, lane, sy, ty });
  }
  return { edges, width, height };
}
function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  content?: string,
) {
  const el = document.createElement(tag);
  el.className = className;
  if (content !== undefined) el.textContent = content;
  return el;
}
function svg<K extends keyof SVGElementTagNameMap>(tag: K) {
  return document.createElementNS("http://www.w3.org/2000/svg", tag);
}

export function renderCanvas(
  container: HTMLElement,
  options: CanvasOptions,
): void {
  const {
    diagram,
    state,
    overrides,
    onSelect,
    onMove,
    onOverride,
    onLink,
    onUnlink,
  } = options;
  let selected = options.selected;
  const cardNodes = new Map<string, HTMLElement>();
  const manualIds = new Set(
    state.manualRelations?.map((relation) => relation.id),
  );
  const layout = layoutDiagram(diagram, state, overrides);
  const surface = element("div", "diagram");
  const lines = svg("svg");
  lines.setAttribute("class", "relationship-layer");
  const alignmentLayer = svg("svg");
  alignmentLayer.setAttribute("class", "alignment-layer");
  alignmentLayer.setAttribute("aria-hidden", "true");
  const previewLine = svg("line");
  previewLine.setAttribute("class", "field-link-preview");
  const fieldRows = new WeakMap<Element, FieldEndpoint>();
  let fieldDrag:
    | {
        id: number;
        source: HTMLElement;
        x: number;
        y: number;
        moved: boolean;
      }
    | undefined;
  let highlightedRow: Element | undefined;

  function fieldTarget(event: PointerEvent) {
    const row = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest(".column-row");
    return row && row !== fieldDrag?.source && fieldRows.has(row)
      ? row
      : undefined;
  }
  function clearFieldDrag(event: PointerEvent) {
    if (event.pointerId !== fieldDrag?.id) return;
    fieldDrag = undefined;
    highlightedRow?.classList.remove("link-target");
    highlightedRow = undefined;
    previewLine.remove();
  }
  surface.onpointermove = (event) => {
    if (!fieldDrag || event.pointerId !== fieldDrag.id) return;
    if (
      !fieldDrag.moved &&
      Math.hypot(event.clientX - fieldDrag.x, event.clientY - fieldDrag.y) < 4
    )
      return;
    fieldDrag.moved = true;
    const target = fieldTarget(event);
    if (target !== highlightedRow) {
      highlightedRow?.classList.remove("link-target");
      target?.classList.add("link-target");
      highlightedRow = target;
    }
    const bounds = surface.getBoundingClientRect();
    const origin = fieldDrag.source.getBoundingClientRect();
    previewLine.setAttribute(
      "x1",
      String(origin.left + origin.width / 2 - bounds.left),
    );
    previewLine.setAttribute(
      "y1",
      String(origin.top + origin.height / 2 - bounds.top),
    );
    previewLine.setAttribute("x2", String(event.clientX - bounds.left));
    previewLine.setAttribute("y2", String(event.clientY - bounds.top));
    if (!previewLine.parentNode) lines.append(previewLine);
  };
  surface.onpointerup = (event) => {
    if (!fieldDrag || event.pointerId !== fieldDrag.id) return;
    const targetRow = fieldDrag.moved ? fieldTarget(event) : undefined;
    const source = fieldRows.get(fieldDrag.source);
    const target = targetRow && fieldRows.get(targetRow);
    clearFieldDrag(event);
    if (source && target) onLink(source, target);
  };
  surface.onpointercancel = surface.onlostpointercapture = clearFieldDrag;
  const edgeNodes = layout.edges.map(({ relation }) => {
    const edge = svg("path");
    const hit = svg("path");
    hit.setAttribute("class", "edge-hit");
    const manual = manualIds.has(relation.id);
    edge.setAttribute("class", manual ? "edge manual" : "edge");
    edge.setAttribute("tabindex", "0");
    edge.onfocus = () => selectCard(null);
    hit.onclick = edge.onclick = () => edge.focus({ preventScroll: true });
    edge.onkeydown = (event) => {
      if (event.key !== "Delete") return;
      event.preventDefault();
      onUnlink(relation.id);
    };
    const title = svg("title");
    const notes = notesFor(state, "relation", relation.id);
    title.textContent =
      relation.label +
      ": " +
      relation.sourceColumn +
      " → " +
      relation.targetColumn +
      "（选中后按 Delete 从画布移除）" +
      (notes.length ? "\n" + notes.map((n) => n.text).join("\n") : "");
    edge.setAttribute("aria-label", title.textContent);
    hit.append(title);
    lines.append(edge, hit);
    let badge: SVGTextElement | undefined;
    if (notes.length) {
      badge = svg("text");
      badge.setAttribute("class", "relation-note");
      badge.textContent = "•";
      badge.append(title.cloneNode(true));
      lines.append(badge);
    }
    return { edge, hit, badge, relation };
  });
  function updateSelection() {
    const neighbors = new Set<string>();
    for (const { edge, relation } of edgeNodes) {
      const active =
        selected === relation.sourceTable || selected === relation.targetTable;
      edge.classList.toggle("active", active);
      edge.classList.toggle("muted", selected !== null && !active);
      if (active) {
        neighbors.add(relation.sourceTable);
        neighbors.add(relation.targetTable);
      }
    }
    for (const [id, node] of cardNodes) {
      node.classList.toggle("selected", id === selected);
      node.classList.toggle("related", id !== selected && neighbors.has(id));
      node.classList.toggle(
        "dimmed",
        selected !== null && id !== selected && !neighbors.has(id),
      );
      node
        .querySelector(".table-name")
        ?.setAttribute("aria-pressed", String(id === selected));
    }
  }
  function selectCard(id: string | null) {
    if (selected === id) return;
    selected = id;
    updateSelection();
    onSelect(id);
  }
  function updateGeometry({
    edges,
    width,
    height,
  }: ReturnType<typeof routeRelations>) {
    surface.style.width = width + "px";
    surface.style.height = height + "px";
    lines.setAttribute("width", String(width));
    lines.setAttribute("height", String(height));
    edges.forEach(({ path, lane, sy, ty }, index) => {
      const { edge, hit, badge } = edgeNodes[index];
      edge.setAttribute("d", path);
      hit.setAttribute("d", path);
      badge?.setAttribute("x", String(lane + 3));
      badge?.setAttribute("y", String((sy + ty) / 2));
    });
  }
  updateGeometry(layout);
  surface.append(lines, alignmentLayer);
  for (const card of layout.cards) {
    const { table, columns, x, y, height } = card;
    const node = element("article", "table-card");
    cardNodes.set(table.id, node);
    Object.assign(node.style, {
      left: x + "px",
      top: y + "px",
      width: CARD_WIDTH + "px",
      height: height + "px",
    });
    node.dataset.tableId = table.id;
    node.onpointerdown = (event) => {
      if (event.button === 0) selectCard(table.id);
    };
    node.onclick = () => selectCard(table.id);
    const header = element("header", "table-header");
    const label = tableLabel(table);
    const title = element("button", "table-name", label);
    title.title =
      qualifiedTableLabel(table) +
      "（拖动标题移动，选中后按 Delete 移回选择栏）";
    title.onfocus = () => selectCard(table.id);
    const controls = element("div", "table-controls");
    const select = element("select", "local-level");
    select.setAttribute("aria-label", label + " 局部粒度");
    const inherit = element("option", "", "跟随全局");
    inherit.value = "";
    select.append(inherit);
    for (const level of levels) {
      const opt = element("option", "", level);
      opt.value = level;
      select.append(opt);
    }
    select.value = overrides.get(table.id) ?? "";
    select.onchange = () =>
      onOverride(
        table.id,
        levels.find((level) => level === select.value) ?? null,
      );
    controls.append(select);
    const notes = notesFor(state, "table", table.id);
    if (notes.length) {
      const badge = element("span", "note-badge", String(notes.length));
      badge.title = notes.map((n) => n.text).join("\n");
      controls.append(badge);
    }
    const top = element("div", "table-top");
    top.append(title, controls);
    const comment = element("div", "table-comment", table.comment || "");
    comment.title = table.comment;
    header.append(top, comment);
    const guides: Partial<Record<Axis, AlignmentGuide>> = {};
    function clearGuide(axis: Axis) {
      const guide = guides[axis];
      if (!guide) return;
      window.clearTimeout(guide.timer);
      guide.line.remove();
      delete guides[axis];
    }
    function updateGuide(axis: Axis) {
      const positionAxis = axis.endsWith("X") || axis === "x" ? "x" : "y";
      const coordinate = coordinateFor(card, axis);
      let nearest: Card | undefined;
      let bestDistance = Infinity;
      for (const other of layout.cards) {
        if (other === card) continue;
        if (other[positionAxis] > MAX_POSITION) continue;
        const distance = Math.abs(coordinate - coordinateFor(other, axis));
        if (distance <= ALIGNMENT_DISTANCE && distance < bestDistance) {
          nearest = other;
          bestDistance = distance;
        }
      }
      if (!nearest) {
        clearGuide(axis);
        return;
      }
      const guideCoordinate = coordinateFor(nearest, axis);
      let guide = guides[axis];
      if (guide?.coordinate !== guideCoordinate) {
        clearGuide(axis);
        const line = svg("line");
        alignmentLayer.append(line);
        guide = guides[axis] = {
          coordinate: guideCoordinate,
          reference: nearest,
          line,
          expires: performance.now() + GUIDE_DURATION,
          timer: window.setTimeout(() => line.remove(), GUIDE_DURATION),
        };
      }
      guide.reference = nearest;
      const vertical = positionAxis === "x";
      const start = vertical
        ? Math.min(nearest.y, card.y)
        : Math.min(nearest.x, card.x);
      const end = vertical
        ? Math.max(nearest.y + nearest.height, card.y + card.height)
        : Math.max(nearest.x, card.x) + CARD_WIDTH;
      guide.line.setAttribute("x1", String(vertical ? guideCoordinate : start));
      guide.line.setAttribute("x2", String(vertical ? guideCoordinate : end));
      guide.line.setAttribute("y1", String(vertical ? start : guideCoordinate));
      guide.line.setAttribute("y2", String(vertical ? end : guideCoordinate));
    }
    let drag:
      | { id: number; offset: Position; origin: Position; moved: boolean }
      | undefined;
    header.onpointerdown = (event) => {
      const target = event.target as HTMLElement;
      if (drag || event.button !== 0 || target.closest("select")) return;
      const bounds = surface.getBoundingClientRect();
      drag = {
        id: event.pointerId,
        offset: {
          x: event.clientX - bounds.left - card.x,
          y: event.clientY - bounds.top - card.y,
        },
        origin: { x: card.x, y: card.y },
        moved: false,
      };
      target.setPointerCapture(event.pointerId);
    };
    function preview(position: Position) {
      Object.assign(card, position);
      node.style.left = card.x + "px";
      node.style.top = card.y + "px";
      const geometry = routeRelations(layout.cards, diagram.relations);
      geometry.width = Math.max(geometry.width, layout.width);
      geometry.height = Math.max(geometry.height, layout.height);
      updateGeometry(geometry);
    }
    function positionAt(event: PointerEvent, offset: Position): Position {
      const bounds = surface.getBoundingClientRect();
      return {
        x: Math.min(
          MAX_POSITION,
          Math.max(0, event.clientX - bounds.left - offset.x),
        ),
        y: Math.min(
          MAX_POSITION,
          Math.max(0, event.clientY - bounds.top - offset.y),
        ),
      };
    }
    header.onpointermove = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const { x, y } = positionAt(event, drag.offset);
      if (!drag.moved && Math.hypot(x - drag.origin.x, y - drag.origin.y) < 4)
        return;
      drag.moved = true;
      node.classList.add("dragging");
      preview({ x, y });
      axes.forEach(updateGuide);
    };
    header.onpointerup = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const { moved, offset } = drag;
      drag = undefined;
      const position = positionAt(event, offset);
      const now = performance.now();
      const alignedPositions: [string, Position][] = [];
      const nearest: Partial<
        Record<"x" | "y", { distance: number; value: number; reference: Card }>
      > = {};
      for (const axis of axes) {
        const guide = guides[axis];
        const positionAxis = axis.endsWith("X") || axis === "x" ? "x" : "y";
        const offset =
          axis === "centerX"
            ? CARD_WIDTH / 2
            : axis === "centerY"
              ? card.height / 2
              : 0;
        const distance = guide
          ? Math.abs(guide.coordinate - (position[positionAxis] + offset))
          : Infinity;
        const candidate = nearest[positionAxis];
        if (
          guide &&
          guide.expires > now &&
          distance <= ALIGNMENT_DISTANCE &&
          (!candidate || distance < candidate.distance)
        ) {
          nearest[positionAxis] = {
            distance,
            value: guide.coordinate - offset,
            reference: guide.reference,
          };
        }
        clearGuide(axis);
      }
      for (const [axis, alignment] of Object.entries(nearest) as [
        "x" | "y",
        NonNullable<typeof nearest.x>,
      ][]) {
        position[axis] = alignment.value;
        const { table, x, y } = alignment.reference;
        if (x <= MAX_POSITION && y <= MAX_POSITION)
          alignedPositions.push([table.id, { x, y }]);
      }
      node.classList.remove("dragging");
      if (moved)
        onMove(table.id, position, Object.fromEntries(alignedPositions));
    };
    header.onpointercancel = header.onlostpointercapture = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      if (drag.moved) preview(drag.origin);
      drag = undefined;
      axes.forEach(clearGuide);
      node.classList.remove("dragging");
    };
    node.append(header);
    for (const column of columns) {
      const row = element("div", "column-row");
      fieldRows.set(row, { table: table.id, column: column.name });
      row.onpointerdown = (event) => {
        if (fieldDrag || event.button !== 0 || !event.isPrimary) return;
        surface.setPointerCapture(event.pointerId);
        fieldDrag = {
          id: event.pointerId,
          source: row,
          x: event.clientX,
          y: event.clientY,
          moved: false,
        };
      };
      const flags = [
        column.primaryKey ? "PK" : "",
        column.foreignKey ? "FK" : "",
        column.unique ? "UQ" : "",
        !column.nullable ? "NN" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const name = element("span", "column-name", column.name);
      const type = element("span", "column-type", column.type);
      const constraint = element("span", "column-constraint", flags);
      row.title = [
        column.name,
        column.type,
        flags,
        column.defaultValue !== undefined
          ? "DEFAULT " + column.defaultValue
          : "",
        column.comment,
        "拖动到另一字段建立关系",
      ]
        .filter(Boolean)
        .join(" · ");
      row.append(name, type, constraint);
      node.append(row);
    }
    surface.append(node);
  }
  updateSelection();
  container.replaceChildren(surface);
}

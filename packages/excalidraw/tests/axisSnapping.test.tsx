import React from "react";

import { KEYS } from "@excalidraw/common";
import { pointFrom } from "@excalidraw/math";
import { LinearElementEditor } from "@excalidraw/element";

import type { LocalPoint, Radians } from "@excalidraw/math";
import type { ExcalidrawLinearElement } from "@excalidraw/element/types";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { Keyboard, Pointer, UI } from "./helpers/ui";
import { act, render } from "./test-utils";

import type { AxisSnapLine } from "../snapping";
import type { KeyboardModifiers } from "./helpers/ui";

const { h } = window;
const mouse = new Pointer("mouse");

const axisLines = () =>
  h.state.snapLines.filter(
    (line): line is AxisSnapLine => line.type === "axis",
  );
const directions = () => axisLines().map((line) => line.direction);

const lastLinear = () =>
  h.elements[h.elements.length - 1] as ExcalidrawLinearElement;

const globalPoints = (element: ExcalidrawLinearElement) =>
  LinearElementEditor.getPointsGlobalCoordinates(
    element,
    h.app.scene.getNonDeletedElementsMap(),
  );

/** Draws by dragging, returning the element and the guides before release */
const draw = (
  tool: "line" | "arrow",
  [x, y]: [number, number],
  [dx, dy]: [number, number],
  modifiers: KeyboardModifiers = {},
) => {
  UI.clickTool(tool);
  let guides: string[] = [];
  Keyboard.withModifierKeys(modifiers, () => {
    mouse.reset();
    mouse.downAt(x, y);
    // more than one step, like a real drag
    mouse.move(dx / 2, dy / 2);
    mouse.move(dx / 2, dy / 2);
    guides = directions();
    mouse.up();
  });
  const element = lastLinear();
  const points = globalPoints(element);
  const first = points[0];
  const last = points[points.length - 1];
  return { element, guides, dx: last[0] - first[0], dy: last[1] - first[1] };
};

/** Adds a selected line, ready for its points to be dragged */
const addLine = (
  points: [number, number][],
  props: { angle?: Radians; polygon?: boolean; isEditing?: boolean } = {},
) => {
  const { isEditing, polygon, angle } = props;
  const element = API.createElement({
    type: "line",
    x: 100,
    y: 100,
    width: 200,
    height: 100,
    angle,
    points: points.map(([x, y]) => pointFrom<LocalPoint>(x, y)),
    ...(polygon ? { polygon } : {}),
  }) as ExcalidrawLinearElement;
  API.setElements([element]);
  act(() => {
    h.setState({
      selectedElementIds: { [element.id]: true },
      selectedLinearElement: new LinearElementEditor(
        element as any,
        h.app.scene.getNonDeletedElementsMap(),
        isEditing,
      ),
    });
  });
  return element;
};

/** Drags a point to a scene position, returning the guides before release */
const dragPoint = (index: number, [x, y]: [number, number], grabOffset = 0) => {
  const [px, py] = globalPoints(lastLinear())[index];
  mouse.reset();
  mouse.moveTo(px + grabOffset, py + grabOffset);
  mouse.downAt(px + grabOffset, py + grabOffset);
  mouse.moveTo((px + x) / 2 + grabOffset, (py + y) / 2 + grabOffset);
  mouse.moveTo(x + grabOffset, y + grabOffset);
  const guides = directions();
  mouse.upAt(x + grabOffset, y + grabOffset);
  return guides;
};

describe("straight line guides", () => {
  beforeEach(async () => {
    await render(<Excalidraw handleKeyboardGlobally={true} />);
    API.setAppState({
      objectsSnapModeEnabled: true,
      width: 1600,
      height: 1200,
    });
  });

  describe.each(["line", "arrow"] as const)("drawing a %s", (tool) => {
    it("snaps to horizontal and shows a guide until release", () => {
      const { guides, dx, dy } = draw(tool, [100, 100], [200, 6]);
      expect(dy).toBeCloseTo(0);
      expect(dx).toBeCloseTo(200);
      expect(guides).toEqual(["horizontal"]);
      expect(h.state.snapLines).toEqual([]);
    });

    it("snaps to vertical, also backwards", () => {
      const { guides, dx, dy } = draw(tool, [300, 400], [-6, -200]);
      expect(dx).toBeCloseTo(0);
      expect(dy).toBeCloseTo(-200);
      expect(guides).toEqual(["vertical"]);
    });

    it("doesn't snap beyond the snap distance", () => {
      const { guides, dy } = draw(tool, [100, 100], [600, 10]);
      expect(dy).toBeCloseTo(10);
      expect(guides).toEqual([]);
    });

    it("doesn't force a short one straight", () => {
      const { guides, dy } = draw(tool, [100, 100], [40, 6]);
      expect(dy).toBeCloseTo(6);
      expect(guides).toEqual([]);
    });
  });

  it("keeps the snap distance the same on screen at any zoom", () => {
    API.setAppState({ zoom: { value: 2 as any } });
    // 400 and 10 px on screen are 200 and 5 in the scene: over 8 px
    expect(draw("line", [100, 100], [400, 10]).dy).toBeCloseTo(5);
    expect(draw("line", [100, 300], [400, 6]).dy).toBeCloseTo(0);
  });

  it("doesn't snap with Cmd held, the setting off or a grid", () => {
    expect(draw("line", [100, 100], [200, 6], { ctrl: true }).dy).toBeCloseTo(
      6,
    );

    API.setAppState({ objectsSnapModeEnabled: false });
    const off = draw("line", [100, 200], [200, 6]);
    expect(off.dy).toBeCloseTo(6);
    expect(off.guides).toEqual([]);

    API.setAppState({
      objectsSnapModeEnabled: true,
      gridModeEnabled: true,
      gridSize: 5 as any,
    });
    expect(draw("line", [100, 300], [200, 5]).dy).toBeCloseTo(5);
  });

  it("leaves the Shift angle lock alone, but shows when it's straight", () => {
    const flat = draw("line", [100, 100], [200, 20], { shift: true });
    expect(flat.dy).toBeCloseTo(0);
    expect(flat.guides).toEqual(["horizontal"]);

    const slanted = draw("line", [100, 300], [200, 200], { shift: true });
    expect(slanted.dy).toBeCloseTo(slanted.dx);
    expect(slanted.guides).toEqual([]);
  });

  it("snaps each segment of a line placed by clicking", () => {
    UI.clickTool("line");
    mouse.reset();
    mouse.clickAt(100, 100);
    mouse.moveTo(200, 103);
    mouse.moveTo(300, 105);
    expect(directions()).toEqual(["horizontal"]);
    mouse.clickAt(300, 105);
    mouse.moveTo(302, 200);
    mouse.moveTo(304, 300);
    expect(directions()).toEqual(["vertical"]);
    mouse.clickAt(304, 300);
    Keyboard.keyPress(KEYS.ENTER);

    const points = globalPoints(lastLinear());
    expect(points).toHaveLength(3);
    expect(points[1][1]).toBeCloseTo(points[0][1]);
    expect(points[2][0]).toBeCloseTo(points[1][0]);
    expect(h.state.snapLines).toEqual([]);
  });

  it("still closes a line whose end is dropped near its start", () => {
    UI.clickTool("line");
    mouse.reset();
    mouse.clickAt(100, 100);
    for (const [x, y] of [
      [300, 100],
      [300, 300],
      [107, 300],
    ]) {
      mouse.moveTo(x - 10, y - 10);
      mouse.moveTo(x, y);
      mouse.clickAt(x, y);
    }
    // near enough to the start to close, and to line up with the last corner
    mouse.moveTo(101, 150);
    mouse.moveTo(101, 105);
    mouse.clickAt(101, 105);

    const { points } = lastLinear();
    expect(h.state.multiElement).toBe(null);
    expect(points[points.length - 1]).toEqual(points[0]);
  });

  describe("dragging a point", () => {
    it("snaps an end, wherever the handle was grabbed", () => {
      addLine([
        [0, 0],
        [200, 100],
      ]);
      expect(dragPoint(1, [320, 105], 2)).toEqual(["horizontal"]);
      const [a, b] = globalPoints(lastLinear());
      expect(b[1]).toBeCloseTo(a[1]);
      expect(b[0]).toBeCloseTo(320);
      expect(h.state.snapLines).toEqual([]);
    });

    it("snaps a middle point into a right angle", () => {
      addLine(
        [
          [0, 0],
          [100, 60],
          [200, 200],
        ],
        { isEditing: true },
      );
      expect(dragPoint(1, [295, 104]).sort()).toEqual([
        "horizontal",
        "vertical",
      ]);
      const [a, b, c] = globalPoints(lastLinear());
      expect(b[1]).toBeCloseTo(a[1]);
      expect(b[0]).toBeCloseTo(c[0]);
    });

    it("snaps the first corner of a polygon to both its neighbors", () => {
      addLine(
        [
          [0, 0],
          [200, 40],
          [200, 200],
          [40, 200],
          [0, 0],
        ],
        { isEditing: true, polygon: true },
      );
      dragPoint(0, [137, 144]);
      const points = globalPoints(lastLinear());
      expect(points[0][0]).toBeCloseTo(140);
      expect(points[0][1]).toBeCloseTo(140);
      expect(points[4]).toEqual(points[0]);
    });

    it("snaps to the screen's axes when the line is rotated", () => {
      addLine(
        [
          [0, 0],
          [200, 0],
        ],
        { angle: (Math.PI / 6) as Radians },
      );
      const [a] = globalPoints(lastLinear());
      expect(dragPoint(1, [a[0] + 200, a[1] + 5])).toEqual(["horizontal"]);
      const [start, end] = globalPoints(lastLinear());
      expect(end[1]).toBeCloseTo(start[1]);
    });
  });

  describe("arrows bound to shapes", () => {
    const rect = (x: number, y: number) =>
      API.createElement({ type: "rectangle", x, y, width: 100, height: 100 });

    it("stays straight when it starts at a shape", () => {
      API.setElements([rect(100, 100)]);
      const { element, guides, dy } = draw("arrow", [203, 140], [300, 6]);
      expect((element as any).startBinding).not.toBe(null);
      expect(dy).toBeCloseTo(0);
      expect(guides).toEqual(["horizontal"]);
    });

    it("stays straight when it ends at a shape", () => {
      API.setElements([rect(400, 100)]);
      const { element, guides, dy } = draw("arrow", [100, 130], [295, 6]);
      expect((element as any).endBinding).not.toBe(null);
      expect(dy).toBeCloseTo(0);
      expect(guides).toEqual(["horizontal"]);
    });

    it("stays straight between two shapes", () => {
      API.setElements([rect(100, 100), rect(400, 100)]);
      const { element, guides, dy } = draw("arrow", [203, 130], [192, 6]);
      expect((element as any).startBinding).not.toBe(null);
      expect((element as any).endBinding).not.toBe(null);
      expect(dy).toBeCloseTo(0);
      expect(guides).toEqual(["horizontal"]);
    });

    it("never shows a guide for an arrow that isn't straight", () => {
      API.setElements([rect(100, 100), rect(400, 130)]);
      for (let offset = -12; offset <= 12; offset += 3) {
        const { guides, dy } = draw("arrow", [203, 150], [192, offset]);
        expect([offset, guides.length > 0]).toEqual([
          offset,
          Math.abs(dy) <= 0.01,
        ]);
        API.setElements(h.elements.slice(0, 2));
      }
    });
  });

  it("leaves elbow arrows alone", () => {
    API.setAppState({ currentItemArrowType: "elbow" });
    const { guides, dy } = draw("arrow", [100, 100], [200, 6]);
    expect(guides).toEqual([]);
    expect(dy).toBeCloseTo(6);
  });

  it("is undone in one step", () => {
    draw("line", [100, 100], [200, 6]);
    expect(h.elements.filter((element) => !element.isDeleted)).toHaveLength(1);
    Keyboard.undo();
    expect(h.elements.filter((element) => !element.isDeleted)).toHaveLength(0);
  });
});

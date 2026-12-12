import React from "react";

import { arrayToMap } from "@excalidraw/common";
import { getTransformHandles } from "@excalidraw/element";

import type { TransformHandleDirection } from "@excalidraw/element";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { Keyboard, Pointer, UI } from "./helpers/ui";
import { act, render } from "./test-utils";

import type { SizeSnapLine, SnapLine } from "../snapping";
import type { KeyboardModifiers } from "./helpers/ui";

const { h } = window;
const mouse = new Pointer("mouse");

const latest = (element: ExcalidrawElement) =>
  h.elements.find((el) => el.id === element.id)!;

const sizeLines = (lines: readonly SnapLine[] = h.state.snapLines) =>
  lines.filter((line): line is SizeSnapLine => line.type === "size");

/**
 * Drags a resize handle like a user, and returns the guides shown just before
 * letting go (they're cleared on release).
 */
const resize = (
  element: ExcalidrawElement,
  handle: TransformHandleDirection,
  [dx, dy]: [number, number],
  modifiers: KeyboardModifiers = {},
) => {
  act(() => {
    h.setState({ selectedElementIds: { [element.id]: true } });
  });
  const handleCoords = getTransformHandles(
    element,
    h.state.zoom,
    arrayToMap(h.elements),
    "mouse",
    {},
  )[handle]!;
  let linesBeforeRelease: readonly SnapLine[] = [];
  Keyboard.withModifierKeys(modifiers, () => {
    mouse.reset();
    mouse.down(
      handleCoords[0] + handleCoords[2] / 2,
      handleCoords[1] + handleCoords[3] / 2,
    );
    mouse.move(dx, dy);
    linesBeforeRelease = h.state.snapLines;
    mouse.up();
  });
  return linesBeforeRelease;
};

/** Draws a new shape by dragging, returning it and the guides before release */
const draw = (
  tool: "rectangle" | "ellipse" | "diamond",
  [x, y]: [number, number],
  [dx, dy]: [number, number],
  modifiers: KeyboardModifiers = {},
) => {
  UI.clickTool(tool);
  let linesBeforeRelease: readonly SnapLine[] = [];
  Keyboard.withModifierKeys(modifiers, () => {
    mouse.reset();
    mouse.downAt(x, y);
    mouse.move(dx, dy);
    linesBeforeRelease = h.state.snapLines;
    mouse.up();
  });
  return {
    element: h.elements[h.elements.length - 1],
    lines: linesBeforeRelease,
  };
};

describe("same-size guides", () => {
  let target: ExcalidrawElement;
  let shape: ExcalidrawElement;

  beforeEach(async () => {
    await render(<Excalidraw handleKeyboardGlobally={true} />);
    // far apart, so no edges or centers line up and only sizes can match
    target = API.createElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 200,
      height: 120,
    });
    // big enough to have side handles, which small shapes don't get
    shape = API.createElement({
      type: "rectangle",
      x: 300,
      y: 200,
      width: 160,
      height: 100,
    });
    API.setElements([target, shape]);
    // snapping only compares against shapes in view, and the test viewport
    // is 0×0 unless set
    API.setAppState({
      objectsSnapModeEnabled: true,
      width: 1600,
      height: 1000,
    });
  });

  describe("resizing", () => {
    it("snaps to the exact width of another shape, with guides on both", () => {
      const lines = resize(shape, "e", [37, 0]);

      expect(latest(shape).width).toBe(200);
      expect(latest(shape).x).toBe(300);
      const widthLines = sizeLines(lines).filter(
        (line) => line.direction === "horizontal",
      );
      expect(widthLines).toHaveLength(2);
    });

    it("snaps the height the same way, from the top edge", () => {
      // the top moves up, so the shape grows upwards
      resize(shape, "n", [0, -17]);

      expect(latest(shape).height).toBe(120);
      expect(latest(shape).y + latest(shape).height).toBe(300);
    });

    it("snaps from the left edge too, keeping the right edge in place", () => {
      resize(shape, "w", [-37, 0]);

      expect(latest(shape).width).toBe(200);
      expect(latest(shape).x + latest(shape).width).toBe(460);
    });

    it("snaps both sizes from a corner", () => {
      const lines = resize(shape, "se", [38, 22]);

      expect(latest(shape).width).toBe(200);
      expect(latest(shape).height).toBe(120);
      const directions = sizeLines(lines).map((line) => line.direction);
      expect(directions).toContain("horizontal");
      expect(directions).toContain("vertical");
    });

    it("doesn't snap a size that is too far off", () => {
      const lines = resize(shape, "e", [25, 0]);

      expect(latest(shape).width).toBe(185);
      expect(sizeLines(lines)).toHaveLength(0);
    });

    it("shows guides on every shape with the same size", () => {
      const third = API.createElement({
        type: "ellipse",
        x: 0,
        y: 400,
        width: 200,
        height: 30,
      });
      API.setElements([target, shape, third]);

      const lines = resize(shape, "e", [37, 0]);

      expect(
        sizeLines(lines).filter((line) => line.direction === "horizontal"),
      ).toHaveLength(3);
    });

    it("prefers a closer alignment over a size match", () => {
      // a shape whose left edge is at x=498, 1 away from where the dragged
      // right edge (497) is, closer than the width match (200 is 3 away)
      const neighbour = API.createElement({
        type: "rectangle",
        x: 498,
        y: 600,
        width: 30,
        height: 30,
      });
      API.setElements([target, shape, neighbour]);

      resize(shape, "e", [37, 0]);

      expect(latest(shape).width).toBe(198);
    });

    it("doesn't snap sizes while holding Shift (proportional) or Alt (from the center)", () => {
      resize(shape, "e", [37, 0], { shift: true });
      expect(latest(shape).width).not.toBe(200);

      API.updateElement(latest(shape), { width: 160, height: 100 });
      resize(latest(shape), "e", [37, 0], { alt: true });
      expect(latest(shape).width).not.toBe(200);
    });

    it("doesn't snap rotated shapes", () => {
      API.updateElement(shape, { angle: 0.3 as any });
      resize(latest(shape), "e", [37, 0]);
      expect(latest(shape).width).not.toBe(200);
    });

    it("ignores lines and text as size references", () => {
      const line = API.createElement({
        type: "line",
        x: 0,
        y: 600,
        width: 190,
        height: 0,
      });
      API.setElements([shape, line]);

      resize(shape, "e", [27, 0]);

      expect(latest(shape).width).toBe(187);
    });

    it("does nothing with snapping turned off", () => {
      API.setAppState({ objectsSnapModeEnabled: false });

      const lines = resize(shape, "e", [37, 0]);

      expect(latest(shape).width).toBe(197);
      expect(sizeLines(lines)).toHaveLength(0);
    });
  });

  describe("drawing", () => {
    it("snaps a new shape to the size of an existing one", () => {
      const { element, lines } = draw("rectangle", [700, 300], [197, 117]);

      expect(element.width).toBe(200);
      expect(element.height).toBe(120);
      expect(sizeLines(lines).length).toBeGreaterThanOrEqual(2);
    });

    it("snaps when drawing up and to the left as well", () => {
      const { element } = draw("ellipse", [1000, 600], [-197, -118]);

      expect(element.width).toBe(200);
      expect(element.height).toBe(120);
    });

    it("doesn't snap sizes while drawing with Shift (a square)", () => {
      const { element } = draw("rectangle", [700, 300], [197, 197], {
        shift: true,
      });

      expect(element.width).toBe(element.height);
      expect(element.width).not.toBe(200);
    });
  });
});

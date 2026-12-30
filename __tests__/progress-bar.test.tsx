// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ProgressBar } from "@/components/ui/progress-bar";

afterEach(cleanup);

function fillWidth(container: HTMLElement) {
  return container.querySelector<HTMLElement>('[aria-hidden="true"]')?.style.width;
}

describe("ProgressBar", () => {
  it("states its value through a native, named progress element", () => {
    const { container } = render(<ProgressBar value={2} max={5} label="Steps done" />);
    const bar = screen.getByRole("progressbar", { name: "Steps done" }) as HTMLProgressElement;
    expect(bar.tagName).toBe("PROGRESS");
    expect([bar.value, bar.max]).toEqual([2, 5]);
    expect(fillWidth(container)).toBe("40%");
  });

  it("never draws past its box, nor a width out of an empty scale", () => {
    expect(fillWidth(render(<ProgressBar value={150} max={100} label="over" />).container)).toBe("100%");
    expect(fillWidth(render(<ProgressBar value={-5} max={100} label="under" />).container)).toBe("0%");
    expect(fillWidth(render(<ProgressBar value={0} max={0} label="empty" />).container)).toBe("0%");
  });
});

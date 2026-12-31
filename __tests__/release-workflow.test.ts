import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Deployments read a release's jobs by name before installing it. v2.26.1 passed
// every scan and was installed nowhere: its Trivy jobs had been renamed.
const lines = readFileSync(".github/workflows/docker.yml", "utf8").split(/\r?\n/);

function jobName(id: string): string | undefined {
  const start = lines.indexOf(`  ${id}:`);
  return lines.slice(start + 1).find((line) => line.startsWith("    name: "))?.slice("    name: ".length);
}

describe("the job names a deployment relies on", () => {
  it("keeps amd64's scans under the bare image name, arm64's apart", () => {
    expect(jobName("trivy-scan")).toBe(
      "Trivy image scan (${{ matrix.image }}${{ matrix.platform == 'linux/arm64' && ', arm64' || '' }})"
    );
  });

  it("does not share ci.yml's required check name", () => {
    expect(jobName("test")).not.toBe("Unit tests");
  });
});

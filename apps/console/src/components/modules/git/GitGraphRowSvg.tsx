import { buildSwimlaneGeometry, SWIMLANE_HEIGHT, SWIMLANE_WIDTH, type SwimlanePath, type SwimlaneViewModel } from "../../../lib/scmSwimlanes.js";
import type { BranchLineage } from "../../../lib/gitGraph.js";

/**
 * One commit row's swimlane rail, rendered from the pure geometry in
 * `buildSwimlaneGeometry` (VS Code `scmHistory.ts` grammar, blueprint
 * Addendum §6). Paths use round caps/joins; circles draw on top of paths.
 * Under lineage focus, member paths (matched by exact `fromHash`/`targetHash`
 * edge or landing-commit membership) thicken to 1.75 at full opacity and
 * unrelated paths dim to 0.25.
 */
function pathOnLineage(
  path: SwimlanePath,
  vm: SwimlaneViewModel,
  lineage: BranchLineage | null,
  focused: boolean,
): boolean {
  if (lineage) {
    if (path.fromHash && path.targetHash && lineage.edgeKeys.has(`${path.fromHash}->${path.targetHash}`)) {
      return true;
    }
    return path.targetHash !== undefined && lineage.commitHashes.has(path.targetHash);
  }
  if (!focused) return true;
  return path.fromHash === vm.commit.hash || path.targetHash === vm.commit.hash;
}

export function GitGraphRowSvg({
  vm,
  lineage = null,
  focused = false,
  dimmed = false,
}: {
  vm: SwimlaneViewModel;
  lineage?: BranchLineage | null;
  focused?: boolean;
  dimmed?: boolean;
}) {
  const geom = buildSwimlaneGeometry(vm);
  const circleOpacity = dimmed ? 0.25 : 1;
  return (
    <svg
      aria-hidden
      className="shrink-0 self-stretch"
      width={geom.width}
      height={geom.height}
      viewBox={`0 0 ${geom.width} ${geom.height}`}
    >
      {geom.paths.map((path, i) => {
        const onLineage = pathOnLineage(path, vm, lineage, focused);
        const strokeWidth = dimmed ? path.strokeWidth : onLineage ? 1.75 : path.strokeWidth;
        const opacity = dimmed ? 0.25 : onLineage ? 1 : 0.25;
        return (
          <path
            key={i}
            d={path.d}
            fill="none"
            stroke={path.colorVar}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={opacity}
          />
        );
      })}
      {geom.circles.map((circle, i) => (
        <circle
          key={i}
          cx={circle.cx}
          cy={circle.cy}
          r={circle.r}
          fill={circle.fill}
          stroke={circle.stroke}
          strokeWidth={circle.strokeWidth}
          strokeDasharray={circle.dashArray}
          opacity={circleOpacity}
        />
      ))}
    </svg>
  );
}

/**
 * Pinned uncommitted-changes node (22px row): dashed ring on the HEAD lane
 * with a dashed connector running down into the HEAD lane below.
 */
export function UncommittedRowSvg({
  circleIndex = 0,
  colorVar = "var(--scm-graph-ref)",
  width,
}: {
  circleIndex?: number;
  colorVar?: string;
  width?: number;
}) {
  const height = SWIMLANE_HEIGHT;
  const cx = SWIMLANE_WIDTH * (circleIndex + 1);
  const cy = height / 2;
  const svgWidth = width ?? SWIMLANE_WIDTH * (circleIndex + 2);
  return (
    <svg aria-hidden className="shrink-0 self-stretch" width={svgWidth} height={height} viewBox={`0 0 ${svgWidth} ${height}`}>
      <line
        x1={cx}
        y1={0}
        x2={cx}
        y2={height}
        stroke={colorVar}
        strokeWidth={1}
        strokeLinecap="round"
        strokeDasharray="3,2"
      />
      <circle
        cx={cx}
        cy={cy}
        r={4}
        fill="var(--background)"
        stroke={colorVar}
        strokeWidth={2}
        strokeDasharray="3,2"
      />
    </svg>
  );
}

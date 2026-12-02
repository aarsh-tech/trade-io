"use client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Plus, Trash2 } from "lucide-react";

export type Operand = {
  indicator: string;
  period?: number;
  offset?: number;
  multiplier?: number;
  value?: number;
};
export type Condition = { left: Operand; operator: string; right: Operand };
export type Group = { match: "ALL" | "ANY"; rules: (Condition | Group)[] };
export const selectClass =
  "h-11 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";
export const operators: Record<string, string> = {
  GT: "is above",
  LT: "is below",
  GTE: "is at least",
  LTE: "is at most",
  CROSS_ABOVE: "crosses above",
  CROSS_BELOW: "crosses below",
};
export const defaultRule = (): Condition => ({
  left: { indicator: "CLOSE" },
  operator: "LT",
  right: { indicator: "EMA", period: 15 },
});
export const defaultGroup = (): Group => ({
  match: "ALL",
  rules: [defaultRule()],
});
export const isGroup = (node: Condition | Group): node is Group =>
  "rules" in node;
export const nodeCount = (g?: Group): number =>
  !g
    ? 0
    : 1 + g.rules.reduce((sum, n) => sum + (isGroup(n) ? nodeCount(n) : 1), 0);
export const describeOperand = (o: Operand) =>
  `${o.indicator === "NUMBER" ? o.value : o.indicator.replaceAll("_", " ")}${["EMA", "SMA", "RSI", "VOLUME_SMA"].includes(o.indicator) ? `(${o.period})` : ""}${o.offset ? ` [${o.offset} bars ago]` : ""}${o.multiplier && o.multiplier !== 1 ? ` × ${o.multiplier}` : ""}`;
export function describeGroup(g: Group): string {
  return `(${g.rules.map((n) => (isGroup(n) ? describeGroup(n) : `${describeOperand(n.left)} ${operators[n.operator]} ${describeOperand(n.right)}`)).join(g.match === "ALL" ? " AND " : " OR ")})`;
}
function OperandControl({
  value,
  onChange,
  label,
}: {
  value: Operand;
  onChange: (o: Operand) => void;
  label: string;
}) {
  return (
    <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <legend className="mb-2 text-xs font-medium text-muted-foreground">
        {label}
      </legend>
      <label className="col-span-2 space-y-1 text-xs">
        Indicator
        <select
          className={selectClass}
          value={value.indicator}
          onChange={(e) =>
            onChange({
              indicator: e.target.value,
              period: 14,
              value: 50,
              offset: 0,
              multiplier: 1,
            })
          }
        >
          {[
            "CLOSE",
            "OPEN",
            "HIGH",
            "LOW",
            "EMA",
            "SMA",
            "RSI",
            "VWAP",
            "VOLUME",
            "VOLUME_SMA",
            "NUMBER",
          ].map((i) => (
            <option key={i}>{i}</option>
          ))}
        </select>
      </label>
      {value.indicator === "NUMBER" ? (
        <label className="space-y-1 text-xs">
          Value
          <Input
            required
            type="number"
            step="any"
            value={value.value ?? ""}
            onChange={(e) =>
              onChange({ ...value, value: Number(e.target.value) })
            }
            className="md:h-11"
          />
        </label>
      ) : (
        <>
          <label className="space-y-1 text-xs">
            Candles ago
            <Input
              type="number"
              required
              min={0}
              max={5}
              value={value.offset ?? 0}
              onChange={(e) =>
                onChange({ ...value, offset: Number(e.target.value) })
              }
              className="md:h-11"
            />
          </label>
          <label className="space-y-1 text-xs">
            Multiplier
            <Input
              type="number"
              required
              min={0.01}
              max={100}
              step="any"
              value={value.multiplier ?? 1}
              onChange={(e) =>
                onChange({ ...value, multiplier: Number(e.target.value) })
              }
              className="md:h-11"
            />
          </label>
        </>
      )}
      {["EMA", "SMA", "RSI", "VOLUME_SMA"].includes(value.indicator) && (
        <label className="space-y-1 text-xs">
          Period
          <Input
            required
            type="number"
            min={2}
            max={100}
            value={value.period ?? 14}
            onChange={(e) =>
              onChange({ ...value, period: Number(e.target.value) })
            }
            className="md:h-11"
          />
        </label>
      )}
    </fieldset>
  );
}
export function GroupEditor({
  group,
  onChange,
  label,
  depth = 1,
  budget,
}: {
  group: Group;
  onChange: (g: Group) => void;
  label: string;
  depth?: number;
  budget: number;
}) {
  const replace = (i: number, node: Condition | Group) =>
    onChange({
      ...group,
      rules: group.rules.map((n, j) => (i === j ? node : n)),
    });
  return (
    <fieldset className="min-w-0 space-y-4 rounded-xl border border-border bg-background/40 p-4 sm:p-5">
      <legend className="px-2 text-sm font-semibold">{label}</legend>
      <label className="flex items-center gap-3 text-sm">
        Match
        <select
          className={`${selectClass} max-w-48`}
          value={group.match}
          onChange={(e) =>
            onChange({ ...group, match: e.target.value as Group["match"] })
          }
        >
          <option value="ALL">All of these (AND)</option>
          <option value="ANY">Any of these (OR)</option>
        </select>
      </label>
      {group.rules.map((node, i) => (
        <div
          key={i}
          className="min-w-0 space-y-3 rounded-lg border border-line-subtle bg-card p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {label} · {isGroup(node) ? "Group" : "Condition"} {i + 1}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove ${label} item ${i + 1}`}
              disabled={group.rules.length === 1}
              onClick={() =>
                onChange({
                  ...group,
                  rules: group.rules.filter((_, j) => i !== j),
                })
              }
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
          {isGroup(node) ? (
            <GroupEditor
              label={`${label}.${i + 1}`}
              group={node}
              onChange={(g) => replace(i, g)}
              depth={depth + 1}
              budget={budget}
            />
          ) : (
            <>
              <OperandControl
                label={`${label} condition ${i + 1} left`}
                value={node.left}
                onChange={(left) => replace(i, { ...node, left })}
              />
              <label className="block space-y-1 text-xs">
                Comparison
                <select
                  className={selectClass}
                  value={node.operator}
                  onChange={(e) =>
                    replace(i, { ...node, operator: e.target.value })
                  }
                >
                  {Object.entries(operators).map(([key, value]) => (
                    <option key={key} value={key}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <OperandControl
                label={`${label} condition ${i + 1} right`}
                value={node.right}
                onChange={(right) => replace(i, { ...node, right })}
              />
            </>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={group.rules.length >= 10 || budget < 1}
          onClick={() =>
            onChange({ ...group, rules: [...group.rules, defaultRule()] })
          }
        >
          <Plus className="h-4 w-4" />
          Condition
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={depth >= 3 || group.rules.length >= 10 || budget < 2}
          onClick={() =>
            onChange({ ...group, rules: [...group.rules, defaultGroup()] })
          }
        >
          <Plus className="h-4 w-4" />
          Nested group
        </Button>
      </div>
    </fieldset>
  );
}

"use client";

import * as React from "react";
import { format, parseISO, isValid } from "date-fns";
import type { DateRange } from "react-day-picker";
import { Calendar as CalendarIcon, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface DateRangePickerProps {
  /** YYYY-MM-DD */
  fromDate: string;
  /** YYYY-MM-DD */
  toDate: string;
  /** Optional upper-bound YYYY-MM-DD (e.g. today in IST) */
  maxDate?: string;
  onRangeChange: (from: string, to: string) => void;
  placeholder?: string;
  className?: string;
  align?: "start" | "center" | "end";
}

function parseYmd(ymd: string): Date | undefined {
  if (!ymd) return undefined;
  const parsed = parseISO(ymd);
  return isValid(parsed) ? parsed : undefined;
}

function toYmd(date: Date | undefined): string {
  return date && isValid(date) ? format(date, "yyyy-MM-dd") : "";
}

export function DateRangePicker({
  fromDate,
  toDate,
  maxDate,
  onRangeChange,
  placeholder = "Pick date range",
  className,
  align = "end",
}: DateRangePickerProps) {
  const [open, setOpen] = React.useState(false);

  const selected: DateRange | undefined = React.useMemo(() => {
    const from = parseYmd(fromDate);
    const to = parseYmd(toDate);
    if (!from && !to) return undefined;
    return { from, to };
  }, [fromDate, toDate]);

  const maxD = React.useMemo(() => parseYmd(maxDate ?? ""), [maxDate]);
  const hasRange = Boolean(fromDate || toDate);

  const label = React.useMemo(() => {
    const from = parseYmd(fromDate);
    const to = parseYmd(toDate);
    if (from && to) {
      return `${format(from, "dd MMM yyyy")} – ${format(to, "dd MMM yyyy")}`;
    }
    if (from) return `From ${format(from, "dd MMM yyyy")}`;
    if (to) return `Until ${format(to, "dd MMM yyyy")}`;
    return placeholder;
  }, [fromDate, toDate, placeholder]);

  return (
    <div className={cn("inline-flex items-center gap-1.5", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Select custom date range"
            className={cn(
              "h-9 justify-start gap-2 bg-background text-left text-xs font-medium",
              !hasRange && "text-muted-foreground"
            )}
          >
            <CalendarIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate font-mono">{label}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align={align} className="w-auto p-0">
          <Calendar
            mode="range"
            defaultMonth={selected?.from ?? maxD ?? new Date()}
            selected={selected}
            numberOfMonths={2}
            disabled={maxD ? { after: maxD } : undefined}
            onSelect={(range) => {
              const nextFrom = toYmd(range?.from);
              const nextTo = toYmd(range?.to);
              onRangeChange(nextFrom, nextTo);
              if (range?.from && range?.to && nextFrom !== nextTo) {
                setOpen(false);
              }
            }}
          />
          <div className="flex items-center justify-between border-t border-border px-3 py-2 text-xs">
            <span className="text-muted-foreground">
              {hasRange ? label : "Select start and end dates"}
            </span>
            {hasRange && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  onRangeChange("", "");
                  setOpen(false);
                }}
              >
                Clear
              </Button>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {hasRange && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Clear date range"
          title="Clear Range"
          onClick={() => onRangeChange("", "")}
          className="h-9 w-9 text-muted-foreground hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

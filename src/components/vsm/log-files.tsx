"use client";

import { useState } from "react";
import { ChevronDown, History, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { HistoryFile, SourceId } from "@/lib/vsm/types";

/** Lists the logs in the server's folder. The folder is only read when this is opened. */
export function LogFiles({ source, current, onOpen }: { source: SourceId; current: string | null; onOpen: (file: string) => void }) {
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<HistoryFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setFiles(null);
    setError(null);
    try {
      const res = await fetch(`/api/history/files?source=${source}`, { cache: "no-store" });
      const body = await res.json();
      if (res.ok) setFiles(body.files);
      else setError(body.error ?? res.statusText);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      <PopoverTrigger render={<Button variant="outline" size="sm" className="gap-2" />}>
        <History />
        Old logs
        <ChevronDown className="opacity-60" />
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-96 w-[28rem] max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-1.5">
        {error ? (
          <p className="p-2 text-xs text-rose-300">{error}</p>
        ) : !files ? (
          <Loader2 className="m-2 size-4 animate-spin text-muted-foreground" />
        ) : files.length === 0 ? (
          <p className="p-2 text-xs text-muted-foreground">There are no logs in this folder.</p>
        ) : (
          files.map((f) => (
            <button
              key={f.file}
              type="button"
              title={f.file}
              aria-current={f.log === current}
              onClick={() => {
                setOpen(false);
                onOpen(f.log);
              }}
              className={cn(
                "flex items-center gap-3 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none",
                f.log === current && "bg-muted",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{f.log}</span>
              {f.active && <span className="text-emerald-400">live</span>}
              <span className="shrink-0 text-muted-foreground tabular-nums">{size(f.size)}</span>
            </button>
          ))
        )}
      </PopoverContent>
    </Popover>
  );
}

function size(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

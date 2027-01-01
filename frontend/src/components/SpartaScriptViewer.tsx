"use client";

import React from "react";

interface Props {
  script: string;
}

const TOKEN_REGEX =
  /(&|(?<![A-Za-z0-9_])[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![A-Za-z0-9_]))/g;

function renderHighlightedArgs(text: string): React.ReactNode {
  const parts = text.split(TOKEN_REGEX);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part === "&") {
      return (
        <span key={idx} className="text-violet-400 font-semibold">
          &amp;
        </span>
      );
    }
    if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(part)) {
      return (
        <span key={idx} className="text-amber-300">
          {part}
        </span>
      );
    }
    return (
      <span key={idx} className="text-slate-200">
        {part}
      </span>
    );
  });
}

function renderLine(line: string): React.ReactNode {
  const trimmed = line.trim();
  if (!trimmed) return <span>&nbsp;</span>;

  if (trimmed.includes("[WARNING]")) {
    return (
      <span className="inline-block w-full rounded bg-red-950/60 px-1 text-red-300 font-medium">
        {line}
      </span>
    );
  }

  if (trimmed.startsWith("#")) {
    return <span className="text-slate-500 italic">{line}</span>;
  }

  // Continuation line (indented)
  if (/^\s{4,}/.test(line)) {
    return renderHighlightedArgs(line);
  }

  const match = line.match(/^(\s*)(\S+)([\s\S]*)$/);
  if (!match) return <span className="text-slate-200">{line}</span>;

  const [, indent, cmd, rest] = match;
  return (
    <>
      {indent}
      <span className="text-sky-400 font-semibold">{cmd}</span>
      {renderHighlightedArgs(rest)}
    </>
  );
}

export default function SpartaScriptViewer({ script }: Props) {
  const lines = script.split("\n");

  return (
    <div className="flex-1 min-h-0 overflow-auto bg-slate-950 py-2 font-mono text-[11.5px] leading-[1.55] tabular-nums">
      <div className="inline-block min-w-full">
        {lines.map((line, i) => (
          <div key={i} className="flex px-2 hover:bg-slate-900/70">
            <span className="w-7 shrink-0 select-none pr-2 text-right text-slate-600">
              {i + 1}
            </span>
            <span className="whitespace-pre flex-1">{renderLine(line)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

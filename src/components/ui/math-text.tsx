"use client";

import * as React from "react";
import katex from "katex";
import { cn } from "@/lib/utils";

interface MathSegment {
  type: "text" | "inline-math" | "block-math";
  content: string;
}

function tokenizeMath(input: string): MathSegment[] {
  if (!input) return [];
  const segments: MathSegment[] = [];
  // Match $$...$$, \[...\], \(...\), or $...$ (non-greedy, avoiding bare $)
  const regex = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: "text",
        content: input.slice(lastIndex, match.index),
      });
    }

    if (match[1] !== undefined) {
      segments.push({ type: "block-math", content: match[1] });
    } else if (match[2] !== undefined) {
      segments.push({ type: "block-math", content: match[2] });
    } else if (match[3] !== undefined) {
      segments.push({ type: "inline-math", content: match[3] });
    } else if (match[4] !== undefined) {
      segments.push({ type: "inline-math", content: match[4] });
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ type: "text", content: input.slice(lastIndex) });
  }

  return segments;
}

export function MathText({
  text,
  className,
}: {
  text: string | null | undefined;
  className?: string;
}) {
  const segments = React.useMemo(() => tokenizeMath(text ?? ""), [text]);

  if (!text) return null;

  return (
    <div className={cn("whitespace-pre-wrap break-words leading-relaxed", className)}>
      {segments.map((seg, idx) => {
        if (seg.type === "text") {
          return <React.Fragment key={idx}>{seg.content}</React.Fragment>;
        }
        const displayMode = seg.type === "block-math";
        try {
          const html = katex.renderToString(seg.content.trim(), {
            displayMode,
            throwOnError: false,
            strict: "ignore",
            trust: false,
          });
          return displayMode ? (
            <div
              key={idx}
              className="my-2 overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <span
              key={idx}
              className="inline-block align-middle mx-0.5"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        } catch {
          return (
            <code key={idx} className="px-1 py-0.5 rounded bg-elevated font-mono text-xs">
              {seg.content}
            </code>
          );
        }
      })}
    </div>
  );
}

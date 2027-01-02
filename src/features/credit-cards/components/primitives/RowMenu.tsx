"use client";
import { useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CardMenuContent } from "../CardMenuContent";

/** The ⋯ menu of a table row. It is built when it is first opened: a menu per row is most of what a long table costs to draw. */
export function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  const [used, setUsed] = useState(false);
  const look = { "data-row-menu": true, tabIndex: -1, size: "icon-xs", variant: "ghost", "aria-label": label } as const;
  const dots = <MoreHorizontal className="size-3.5" aria-hidden />;
  if (!used) return <Button {...look} aria-haspopup="menu" aria-expanded={false} onClick={() => setUsed(true)}>{dots}</Button>;
  return <DropdownMenu defaultOpen>
    <DropdownMenuTrigger render={<Button {...look} />}>{dots}</DropdownMenuTrigger>
    <CardMenuContent>{children}</CardMenuContent>
  </DropdownMenu>;
}

"use client";
import type { ComponentProps } from "react";
import { Button as BaseButton } from "@/components/ui/button";
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** The buttons and menus of this page are as large as the text of its list. Only the main action of a place is heavier. */
export const Button = ({ className, variant, ...props }: ComponentProps<typeof BaseButton>) => <BaseButton variant={variant} className={cn("text-xs", variant && variant !== "default" && "font-normal", className)} {...props} />;
export const MenuContent = ({ className, ...props }: ComponentProps<typeof DropdownMenuContent>) => <DropdownMenuContent className={cn("w-auto", className)} {...props} />;
export const MenuItem = ({ className, ...props }: ComponentProps<typeof DropdownMenuItem>) => <DropdownMenuItem className={cn("text-xs whitespace-nowrap", className)} {...props} />;

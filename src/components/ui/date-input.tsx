"use client"

import * as React from "react"
import { CalendarDays } from "lucide-react"
import { format, parse } from "date-fns"

import { DatePickerPanel } from "@/components/ui/date-picker-panel"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat"
import { dateFormatHint, formatTypedDate, parseTypedDate } from "@/lib/dates/typedDate"
import { cn } from "@/lib/utils"

/**
 * The app's date field, the way Actual's works: type the date as free text in
 * the budget's own date format (Settings → Formatting), or pick it from the
 * calendar beside it. `15/8` means this year, `15/8/26` this century, and a
 * pasted ISO date is always understood (see `lib/dates/typedDate`).
 *
 * The value is ISO `yyyy-MM-dd`, or "" for no date. Typing is committed on
 * Enter or when the field is left; text that is not a date stays on screen
 * and is marked, rather than being thrown away or saved as a guess.
 */
function DateInput({
  value,
  onValueChange,
  size = "default",
  className,
  inputClassName,
  dateFormat: dateFormatOverride,
  disabled,
  id,
  title,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  onValidityChange,
  unreadText,
  openOnClick = false,
  ...dataProps
}: {
  value: string
  onValueChange: (value: string) => void
  size?: "sm" | "default"
  /** Sizes the field (usually a width). */
  className?: string
  /** Styles the text box itself, e.g. borderless inside a table cell. */
  inputClassName?: string
  /** The budget's own format unless given. */
  dateFormat?: string
  disabled?: boolean
  id?: string
  title?: string
  "aria-label"?: string
  "aria-invalid"?: boolean
  "aria-describedby"?: string
  /**
   * Told whether the text in the field is a date (or empty). Called as the
   * text is committed, so a form can refuse to submit text that the field
   * itself has refused, rather than submitting the last good value.
   */
  onValidityChange?: (valid: boolean, text: string) => void
  /** What was typed here before and could not be read. The field starts with it, marked. */
  unreadText?: string
  /** A click in the text opens the calendar too. The keyboard stays in the text. */
  openOnClick?: boolean
  [dataAttribute: `data-${string}`]: string | undefined
}) {
  const budgetFormat = useBudgetDateFormat()
  const dateFormat = dateFormatOverride ?? budgetFormat
  const [draft, setDraft] = React.useState(() => unreadText ?? formatTypedDate(value, dateFormat))
  const [invalid, setInvalid] = React.useState(!!unreadText)
  const [open, setOpen] = React.useState(false)
  /** Opened by a click in the text, so the calendar does not take the keyboard. */
  const [beside, setBeside] = React.useState(false)
  const box = React.useRef<HTMLDivElement>(null)
  const calendar = React.useRef<HTMLDivElement>(null)
  const [shown, setShown] = React.useState({ value, dateFormat })
  // A new value from outside (or a format change) replaces what is shown. Text
  // that could not be read stays, marked, when only the format changes.
  if (shown.value !== value || shown.dateFormat !== dateFormat) {
    setShown({ value, dateFormat })
    if (shown.value !== value || !invalid) {
      setDraft(formatTypedDate(value, dateFormat))
      setInvalid(false)
    }
  }

  // The last date handed to `onValueChange`, so Enter followed by the field
  // losing focus (a table moving to the next cell does both) saves it once,
  // not twice while the new value is still on its way back.
  const lastCommitted = React.useRef<string | null>(null)
  React.useEffect(() => {
    lastCommitted.current = null
  }, [value])

  function save(iso: string) {
    if (iso === value || iso === lastCommitted.current) return
    lastCommitted.current = iso
    onValueChange(iso)
  }

  function commit(text: string) {
    if (!text.trim()) {
      setInvalid(false)
      onValidityChange?.(true, "")
      if (value) save("")
      return
    }
    const iso = parseTypedDate(text, dateFormat)
    if (!iso) {
      setInvalid(true)
      onValidityChange?.(false, text)
      return
    }
    setInvalid(false)
    onValidityChange?.(true, text)
    // The same date written another way still tidies up on screen.
    setDraft(formatTypedDate(iso, dateFormat))
    save(iso)
  }

  const selected = value ? parse(value, "yyyy-MM-dd", new Date()) : undefined

  return (
    <div ref={box} className={cn("relative flex w-full min-w-0 items-center", className)}>
      <Input
        {...dataProps}
        id={id}
        size={size}
        title={title}
        aria-label={ariaLabel}
        aria-invalid={invalid || ariaInvalid || undefined}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        placeholder={dateFormatHint(dateFormat)}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value)
          if (invalid) setInvalid(false)
        }}
        onClick={openOnClick ? () => { setBeside(true); setOpen(true) } : undefined}
        onBlur={(event) => {
          commit(event.target.value)
          if (beside && !calendar.current?.contains(event.relatedTarget)) setOpen(false)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            commit(event.currentTarget.value)
            if (beside) setOpen(false)
          }
        }}
        className={cn("pr-7 tabular-nums", inputClassName)}
      />
      <Popover
        open={open}
        onOpenChange={(next, { reason, event }) => {
          // A click in the text belongs to the field.
          if (!next && reason === "outside-press" && event.target instanceof HTMLInputElement && box.current?.contains(event.target)) return
          if (next) setBeside(false)
          setOpen(next)
        }}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              aria-label={ariaLabel ? `Choose ${ariaLabel.toLowerCase()} from a calendar` : "Choose a date from a calendar"}
              className="absolute right-0.5 flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
            >
              <CalendarDays className="size-3.5" aria-hidden="true" />
            </button>
          }
        />
        <PopoverContent ref={calendar} align={beside ? "start" : "end"} anchor={beside ? box : undefined} sideOffset={beside ? 4 : 8} className="w-auto p-0" initialFocus={beside ? false : undefined} finalFocus={beside ? false : undefined} onMouseDown={(event) => { if (beside) event.preventDefault() }}>
          <DatePickerPanel
            key={beside ? value : "own"}
            autoFocus={!beside}
            selected={selected}
            onSelect={(date) => {
              const iso = format(date, "yyyy-MM-dd")
              setInvalid(false)
              onValidityChange?.(true, iso)
              setDraft(formatTypedDate(iso, dateFormat))
              save(iso)
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}

export { DateInput }

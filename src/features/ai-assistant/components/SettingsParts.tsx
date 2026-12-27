/** The name of a section of the settings, what it is about, and what can be done with it as a whole. */
export function SettingsHead({ title, about, action }: { title: string; about: string; action?: React.ReactNode }) {
  return <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 max-w-[76ch] flex-[1_1_20rem]"><h2 className="text-lg leading-tight font-semibold">{title}</h2><p className="pt-0.5 text-[13px] text-muted-foreground">{about}</p></div>{action}</div>;
}

/** A group of settings inside a section. */
export function SettingsGroup({ title, about, action, children }: { title: string; about?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2.5">
      <div className="flex flex-wrap items-end justify-between gap-3"><div className="min-w-0 max-w-[76ch] flex-[1_1_20rem]"><h3 className="text-sm font-semibold">{title}</h3>{about && <p className="text-xs text-muted-foreground">{about}</p>}</div>{action}</div>
      {children}
    </section>
  );
}

/** One setting: what it is on the left, its control on the right. Below it when there is no room. */
export function SettingsRow({ label, about, children }: { label: string; about: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-2 border-b border-border py-3">
      <div className="min-w-0 max-w-[68ch] flex-[1_1_20rem]"><h3 className="text-[13px] font-medium">{label}</h3><div className="space-y-1 text-xs text-muted-foreground">{about}</div></div>
      <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

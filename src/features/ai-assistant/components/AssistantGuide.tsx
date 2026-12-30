"use client";

import { BookOpen, ListChecks, Search, SquareSlash, Undo2, type LucideIcon } from "lucide-react";
import { GuideFrame } from "@/components/ui/guide-frame";
import { Example, Heading, Para, Steps } from "@/components/ui/guide-primitives";
import { Callout, Card } from "@/features/financial-insights/components/guide/guideVisuals";
import { DOCS_BASE_URL } from "@/lib/features/catalogue";
import { INPUT_MARK, MAX_SKILLS } from "@/lib/ai/skills/skill";
import { LookupList } from "./LookupList";

export type AssistantGuideSection = "start" | "skills" | "lookups";
export const ASSISTANT_GUIDE_SECTIONS: [AssistantGuideSection, string][] = [["start", "Getting started"], ["skills", "Skills"], ["lookups", "What it can look up and change"]];
const ICONS: Record<AssistantGuideSection, LucideIcon> = { start: BookOpen, skills: SquareSlash, lookups: Search };

/** The guide of the AI Assistant. `onAsk` puts an example in the question box; it is not sent. */
export function AssistantGuide({ section, onSection, onClose, onAsk }: { section: AssistantGuideSection; onSection: (section: AssistantGuideSection) => void; onClose: () => void; onAsk: (example: string) => void }) {
  const link = (to: AssistantGuideSection, text: string) => <button type="button" className="font-medium text-primary hover:underline" onClick={() => onSection(to)}>{text}</button>;
  return (
    <GuideFrame title="AI Assistant guide" description="What you can ask, how changes are made, and how to write skills." docsUrl={`${DOCS_BASE_URL}user-guide/assistant/`}
      sections={ASSISTANT_GUIDE_SECTIONS} icons={ICONS} section={section} onSection={onSection} onClose={onClose}>

      {section === "start" && <>
        <Para>Ask about your budget in your own words. The assistant looks the figures up in Bench and Actual, and answers from what it found. {link("lookups", "What it can look up and change")} lists everything, each with a question to try.</Para>
        <Steps items={[
          ["Ask", "Type a question and press Enter. Name a period, an account or a category to be exact. You can go on asking in the same conversation."],
          ["Check", "Under each answer are its sources. Open one to see the period, the totals and the rows the answer is based on."],
          ["Decide", "Ask for a change and it is prepared, never made. You see every line before and after, and press Apply yourself."],
        ]} />
        <Heading>Changes: Apply and Undo</Heading>
        <div className="grid max-w-[55rem] gap-3 sm:grid-cols-2">
          <Card icon={ListChecks} title="Nothing is written before Apply">A prepared change waits in the conversation and under Changes. Before it is written, each line is compared with your budget again, and one that changed meanwhile is left alone.</Card>
          <Card icon={Undo2} title="Undo takes it back">Most changes can be undone from the same place. The few that cannot, such as merging payees, say so before you apply them.</Card>
        </div>
        <Heading>What a question costs</Heading>
        <Para>Questions go to the AI provider you chose, with your own key, and it charges you for them. Under an answer you see the model and the tokens it used, and the price where the provider reports it. A model on your own computer costs nothing.</Para>
        <Para>Each question sends the conversation again, so a long one costs more. Start a new conversation for a new subject, and use a smaller model for simple questions.</Para>
        <Callout title="What is sent">Your question and the budget data it looks up. Your passwords and API keys are never sent. The whole list is in Settings, under Privacy &amp; data.</Callout>
      </>}

      {section === "skills" && <>
        <Para>A skill is a request worth running again: what to look up, what to compare and how to answer. Bench brings some, and you can write up to {MAX_SKILLS} of your own for each budget. A skill is only text, so it can never do more than the assistant can.</Para>
        <Heading>Run one</Heading>
        <Example caption="Type / in the question box, choose a skill, and add what it should know" head={["You type", "What happens"]} rows={[
          [<code key="a" className="font-mono">/monthly-review</code>, "Reviews the last complete month."],
          [<code key="b" className="font-mono">/monthly-review March</code>, "Reviews March."],
          [<code key="c" className="font-mono">/can-i-afford a laptop for 1500</code>, "Tries the purchase in your cashflow plan."],
        ]} />
        <Heading>Write your own</Heading>
        <Steps items={[
          ["Let the assistant write it", "Press Make a skill under an answer you would like again, or run Write a skill with me."],
          ["Copy one of Bench's", "Open it under Skills and choose Copy and edit."],
          ["Write it yourself", <>Choose New skill and write as you would ask. Put {INPUT_MARK} where something changes each time.</>],
        ]} />
        <Para>You do not have to name a lookup: the assistant chooses what it needs. Naming one, with <b>Add a lookup</b> in the editor, helps smaller models take the same steps each time. It does not keep the assistant from using others.</Para>
        <Heading>What each setting does</Heading>
        <Example caption="In the editor of a skill" head={["Setting", "What it does"]} rows={[
          ["Group", "The heading the skill stands under. Pick one of Bench's or type a new one."],
          ["Ask for something first", "What the question box asks for when you choose the skill, such as a month."],
          ["May prepare changes", "On, the skill can prepare changes for you to check and apply. Off, it only looks things up."],
          ["The assistant may use it by itself", "On, the assistant can take it up when your question asks for what it does. Off, it runs only when you choose it."],
        ]} />
        <Heading>Share and keep them</Heading>
        <Para><b>Export</b> saves one skill as a SKILL.md file, the format other AI apps use, and <b>Export all</b> saves your own in one archive. <b>Import</b> reads one or several of them, and shows you what is in them before anything is saved.</Para>
      </>}

      {section === "lookups" && <>
        <Para>Choose a question to put it in the question box. It is not sent, so you can change it first. The name in small letters is how a skill can name the lookup.</Para>
        <LookupList onAsk={onAsk} />
      </>}
    </GuideFrame>
  );
}

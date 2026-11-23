import type { ScheduledSkillMention } from '@browseros/shared/schedules'
import {
  $applyNodeReplacement,
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $isElementNode,
  DecoratorNode,
  type LexicalEditor,
  type NodeKey,
  type SerializedLexicalNode,
} from 'lexical'
import { Puzzle, X } from 'lucide-react'
import type { ReactNode } from 'react'

type SerializedMention = SerializedLexicalNode & {
  skillId: string
  name: string
}

export class ScheduledSkillMentionNode extends DecoratorNode<ReactNode> {
  __skillId: string
  __name: string

  constructor(skillId: string, name: string, key?: NodeKey) {
    super(key)
    this.__skillId = skillId
    this.__name = name
  }

  static override getType(): string {
    return 'scheduled-skill-mention'
  }

  static override clone(
    node: ScheduledSkillMentionNode,
  ): ScheduledSkillMentionNode {
    return new ScheduledSkillMentionNode(
      node.__skillId,
      node.__name,
      node.__key,
    )
  }

  static override importJSON(
    node: SerializedMention,
  ): ScheduledSkillMentionNode {
    return $createScheduledSkillMention(node.skillId, node.name)
  }

  override exportJSON(): SerializedMention {
    return {
      ...super.exportJSON(),
      skillId: this.getSkillId(),
      name: this.getTextContent(),
    }
  }

  getSkillId(): string {
    return this.getLatest().__skillId
  }

  override getTextContent(): string {
    return this.getLatest().__name
  }

  override createDOM(): HTMLElement {
    const element = document.createElement('span')
    element.className = 'inline-block max-w-full align-baseline'
    return element
  }

  override updateDOM(): boolean {
    return false
  }

  override decorate(editor: LexicalEditor): ReactNode {
    const name = this.getTextContent()
    const key = this.getKey()
    return (
      <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-blue-700 text-xs dark:border-blue-900 dark:bg-blue-950 dark:text-blue-200">
        <Puzzle className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate" title={name}>
          {name}
        </span>
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded-sm text-slate-500 hover:text-blue-700 focus-visible:outline-blue-500 dark:text-slate-300"
          aria-label={`移除技能 ${name}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            editor.update(() => {
              const node = $getNodeByKey(key)
              node?.selectPrevious()
              node?.remove()
            })
            editor.focus()
          }}
        >
          <X className="size-3" aria-hidden="true" />
        </button>
      </span>
    )
  }
}

export function $createScheduledSkillMention(skillId: string, name: string) {
  return $applyNodeReplacement(new ScheduledSkillMentionNode(skillId, name))
}

export function $readScheduledPrompt() {
  let query = ''
  const mentions: ScheduledSkillMention[] = []
  for (const [index, block] of $getRoot().getChildren().entries()) {
    if (index > 0) query += '\n'
    const children = $isElementNode(block) ? block.getChildren() : [block]
    for (const child of children) {
      const name = child.getTextContent()
      if (child instanceof ScheduledSkillMentionNode) {
        mentions.push({
          skillId: child.getSkillId(),
          name,
          start: query.length,
        })
      }
      query += name
    }
  }
  return { query, mentions }
}

export function $loadScheduledPrompt(
  query: string,
  mentions: ScheduledSkillMention[],
) {
  const paragraph = $createParagraphNode()
  function appendText(text: string) {
    for (const [index, line] of text.split('\n').entries()) {
      if (index > 0) paragraph.append($createLineBreakNode())
      if (line) paragraph.append($createTextNode(line))
    }
  }
  let end = 0
  for (const { skillId, name, start } of mentions) {
    if (start < end || !query.startsWith(name, start)) continue
    appendText(query.slice(end, start))
    paragraph.append($createScheduledSkillMention(skillId, name))
    end = start + name.length
  }
  appendText(query.slice(end))
  $getRoot().clear().append(paragraph)
}

import type { SkillMention } from '@browseros/shared/skill-mentions'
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
import type { ReactNode } from 'react'
import { SkillMentionChip } from './SkillMentionChip'

type SerializedMention = SerializedLexicalNode & {
  skillId: string
  name: string
  automationSessionId?: string
}

export class SkillMentionNode extends DecoratorNode<ReactNode> {
  __skillId: string
  __name: string
  __automationSessionId?: string

  constructor(
    skillId: string,
    name: string,
    automationSessionId?: string,
    key?: NodeKey,
  ) {
    super(key)
    this.__skillId = skillId
    this.__name = name
    this.__automationSessionId = automationSessionId
  }

  static override getType(): string {
    return 'scheduled-skill-mention'
  }

  static override clone(node: SkillMentionNode): SkillMentionNode {
    return new SkillMentionNode(
      node.__skillId,
      node.__name,
      node.__automationSessionId,
      node.__key,
    )
  }

  static override importJSON(node: SerializedMention): SkillMentionNode {
    return $createSkillMention(
      node.skillId,
      node.name,
      node.automationSessionId,
    )
  }

  override exportJSON(): SerializedMention {
    const automationSessionId = this.getAutomationSessionId()
    return {
      ...super.exportJSON(),
      skillId: this.getSkillId(),
      name: this.getTextContent(),
      ...(automationSessionId && { automationSessionId }),
    }
  }

  getSkillId(): string {
    return this.getLatest().__skillId
  }

  getAutomationSessionId(): string | undefined {
    return this.getLatest().__automationSessionId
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
      <SkillMentionChip
        name={name}
        automation={!!this.getAutomationSessionId()}
        onRemove={() => {
          editor.update(() => {
            const node = $getNodeByKey(key)
            node?.selectPrevious()
            node?.remove()
          })
          editor.focus()
        }}
      />
    )
  }
}

export function $createSkillMention(
  skillId: string,
  name: string,
  automationSessionId?: string,
) {
  return $applyNodeReplacement(
    new SkillMentionNode(skillId, name, automationSessionId),
  )
}

export function $readSkillPrompt() {
  let query = ''
  const mentions: SkillMention[] = []
  for (const [index, block] of $getRoot().getChildren().entries()) {
    if (index > 0) query += '\n'
    const children = $isElementNode(block) ? block.getChildren() : [block]
    for (const child of children) {
      const name = child.getTextContent()
      if (child instanceof SkillMentionNode) {
        const automationSessionId = child.getAutomationSessionId()
        mentions.push({
          skillId: child.getSkillId(),
          name,
          start: query.length,
          ...(automationSessionId && { automationSessionId }),
        })
      }
      query += name
    }
  }
  return { query, mentions }
}

export function $loadSkillPrompt(query: string, mentions: SkillMention[]) {
  const paragraph = $createParagraphNode()
  function appendText(text: string) {
    for (const [index, line] of text.split('\n').entries()) {
      if (index > 0) paragraph.append($createLineBreakNode())
      if (line) paragraph.append($createTextNode(line))
    }
  }
  let end = 0
  for (const { skillId, name, start, automationSessionId } of mentions) {
    if (start < end || !query.startsWith(name, start)) continue
    appendText(query.slice(end, start))
    paragraph.append($createSkillMention(skillId, name, automationSessionId))
    end = start + name.length
  }
  appendText(query.slice(end))
  $getRoot().clear().append(paragraph)
}

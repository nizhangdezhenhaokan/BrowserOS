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
}

export class SkillMentionNode extends DecoratorNode<ReactNode> {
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

  static override clone(node: SkillMentionNode): SkillMentionNode {
    return new SkillMentionNode(node.__skillId, node.__name, node.__key)
  }

  static override importJSON(node: SerializedMention): SkillMentionNode {
    return $createSkillMention(node.skillId, node.name)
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
      <SkillMentionChip
        name={name}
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

export function $createSkillMention(skillId: string, name: string) {
  return $applyNodeReplacement(new SkillMentionNode(skillId, name))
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

export function $loadSkillPrompt(query: string, mentions: SkillMention[]) {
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
    paragraph.append($createSkillMention(skillId, name))
    end = start + name.length
  }
  appendText(query.slice(end))
  $getRoot().clear().append(paragraph)
}

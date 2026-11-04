import {
  type ExpertEvidenceIconName,
  expertEvidenceIcons,
} from '@/lib/browseros/expertEvidenceIcons'

export function ExpertEvidenceIcon({ name }: { name: ExpertEvidenceIconName }) {
  return (
    <svg
      className="size-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {expertEvidenceIcons[name].map(({ tag: Tag, attributes }) => (
        <Tag key={JSON.stringify([Tag, attributes])} {...attributes} />
      ))}
    </svg>
  )
}

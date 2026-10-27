import type { FC } from 'react'
import { AppearanceSettingsCard } from './AppearanceSettingsCard'
import { CollectionServiceCard } from './CollectionServiceCard'
import { CustomizationHeader } from './CustomizationHeader'
import { ToolbarSettingsCard } from './ToolbarSettingsCard'

export const CustomizationPage: FC = () => {
  return (
    <div className="fade-in slide-in-from-bottom-5 animate-in space-y-6 duration-500">
      <CustomizationHeader />
      <AppearanceSettingsCard />
      <ToolbarSettingsCard />
      <CollectionServiceCard />
    </div>
  )
}

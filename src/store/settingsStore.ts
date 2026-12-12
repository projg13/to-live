import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface SettingsState {
  githubOwner: string
  githubRepo: string
  githubToken: string
  lastSnapshotAt: string
  cloudSyncUrl: string
  cloudSyncToken: string
  cloudLastVersion: number
  cloudLastSyncAt: string
  defaultHideDone: boolean
  setGithubOwner: (owner: string) => void
  setGithubRepo: (repo: string) => void
  setGithubToken: (token: string) => void
  setLastSnapshotAt: (time: string) => void
  setCloudSyncUrl: (url: string) => void
  setCloudSyncToken: (token: string) => void
  setCloudSyncMeta: (version: number, syncedAt: string) => void
  setDefaultHideDone: (hideDone: boolean) => void
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      githubOwner: '',
      githubRepo: '',
      githubToken: '',
      lastSnapshotAt: '',
      cloudSyncUrl: '',
      cloudSyncToken: '',
      cloudLastVersion: 0,
      cloudLastSyncAt: '',
      defaultHideDone: true,
      setGithubOwner: (githubOwner) => set({ githubOwner }),
      setGithubRepo: (githubRepo) => set({ githubRepo }),
      setGithubToken: (githubToken) => set({ githubToken }),
      setLastSnapshotAt: (lastSnapshotAt) => set({ lastSnapshotAt }),
      setCloudSyncUrl: (cloudSyncUrl) => set({ cloudSyncUrl }),
      setCloudSyncToken: (cloudSyncToken) => set({ cloudSyncToken }),
      setCloudSyncMeta: (cloudLastVersion, cloudLastSyncAt) =>
        set({ cloudLastVersion, cloudLastSyncAt }),
      setDefaultHideDone: (defaultHideDone) => set({ defaultHideDone }),
    }),
    { name: 'to-live-settings' }
  )
)

import { getJSON } from '@/infrastructure/fetch-json'

export type GitHubAccount = {
  login?: string
  installUrl: string
}

export function getGitHubAccount() {
  return getJSON<GitHubAccount | null>('/github-sync/account')
}

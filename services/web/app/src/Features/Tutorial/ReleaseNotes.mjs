import Settings from '@overleaf/settings'

// Change the key only when publishing a new announcement. Return null to pause.
export default function getReleaseNotes() {
  const app = Settings.githubSync?.app
  if (
    !Settings.enableGithubSync ||
    !app?.clientId ||
    !app.clientSecret ||
    !app.slug ||
    !app.tokenKey
  ) {
    return null
  }

  return {
    key: 'lumia-release-github-accounts',
    title: 'GitHub 同步支持绑定个人账号了',
    paragraphs: [
      '在账号设置中连接 GitHub 并授权仓库后，拉取和推送就不用反复填写 Token 了。',
      '每位协作者使用自己的 GitHub 权限同步。项目所有者和管理员可以更换仓库或分支。',
    ],
    action: { label: '前往账号设置', href: '/user/settings#github-sync' },
  }
}

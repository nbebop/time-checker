<script lang="ts">
  import { tick } from 'svelte'
  import { toCsv } from '../shared/export.ts'
  import { payoutCents, type Entry, type Job } from '../shared/money.ts'
  import * as api from './api.ts'
  import { currentMonth, formatMoney, formatMonth, shiftMonth, usesComma } from './format.ts'
  import JobCard from './JobCard.svelte'
  import JobDialog from './JobDialog.svelte'

  type Props = { email: string; onsignedout: (message: string) => void }
  let { email, onsignedout }: Props = $props()

  let month = $state(currentMonth())
  let jobs = $state<Job[]>([])
  let loadedMonth = $state<string | null>(null)
  let error = $state('')
  let showArchived = $state(false)
  let dialog = $state<{ job: Job | null } | null>(null)
  let latestLoad = 0

  // Checked jobs are settled, so they go below the ones that still need attention.
  const visible = $derived(
    jobs
      .filter((job) => !job.archived || job.entry || showArchived)
      .sort((a, b) => Number(!!a.entry?.checked) - Number(!!b.entry?.checked)),
  )
  const hiddenArchived = $derived(jobs.filter((job) => job.archived && !job.entry).length)
  const totals = $derived.by(() => {
    let expected = 0
    let checked = 0
    for (const { entry } of jobs) {
      if (!entry) continue
      const amount = payoutCents(entry)
      expected += amount
      if (entry.checked) checked += amount
    }
    return { expected, checked, open: expected - checked }
  })

  async function load() {
    const request = ++latestLoad
    const wanted = month
    try {
      const result = await api.listJobs(wanted)
      if (request !== latestLoad) return
      jobs = result
      loadedMonth = wanted
      error = ''
    } catch (cause) {
      if (request === latestLoad) error = (cause as Error).message
    }
  }

  function goTo(target: string) {
    month = target
    void load()
  }

  async function applyEntry(id: number, forMonth: string, entry: Entry) {
    if (forMonth !== loadedMonth) return
    const job = jobs.find((candidate) => candidate.id === id)
    if (!job) return
    const focused = document.activeElement
    job.entry = entry
    job.hasHistory = true
    // A changed check moves the card, and a moved element loses focus.
    await tick()
    if (focused instanceof HTMLElement && document.activeElement === document.body) focused.focus()
  }

  // A card can be gone by the time its save fails, so the message must appear here.
  function reportLostSave(job: Job, forMonth: string, message: string) {
    error = `${job.name}, ${formatMonth(forMonth)} was not saved. ${message}`
  }

  async function leave(action: () => Promise<void>, message: string) {
    try {
      await action()
      onsignedout(message)
    } catch (cause) {
      error = (cause as Error).message
      scrollTo({ top: 0 })
    }
  }

  async function exportData() {
    try {
      const file = new Blob([toCsv(await api.exportJobs(), usesComma)], { type: 'text/csv' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(file)
      link.download = 'tickmypay.csv'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
    } catch (cause) {
      error = (cause as Error).message
      scrollTo({ top: 0 })
    }
  }

  function deleteAccount() {
    const question = `Delete the account ${email}, with all its jobs and months? This cannot be undone.`
    if (confirm(question)) void leave(api.deleteAccount, 'Your account and all its data are deleted.')
  }

  void load()
</script>

<header>
  <div class="bar">
    <div class="month">
      <button class="arrow" aria-label="Previous month" onclick={() => goTo(shiftMonth(month, -1))}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5 5 8l5.5 5.5" /></svg>
      </button>
      <h1 aria-live="polite">{formatMonth(month)}</h1>
      <button class="arrow" aria-label="Next month" onclick={() => goTo(shiftMonth(month, 1))}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 2.5 11 8l-5.5 5.5" /></svg>
      </button>
      {#if month !== currentMonth()}
        <button class="quiet" onclick={() => goTo(currentMonth())}>This month</button>
      {/if}
    </div>
    <button class="primary" onclick={() => (dialog = { job: null })}>Add job</button>
  </div>

  {#if loadedMonth === month && jobs.length}
    <dl class="totals">
      <div><dt>Expected</dt><dd>{formatMoney(totals.expected)}</dd></div>
      <div class="settled"><dt>Checked</dt><dd>{formatMoney(totals.checked)}</dd></div>
      <div class="open"><dt>Still open</dt><dd>{formatMoney(totals.open)}</dd></div>
    </dl>
  {/if}
</header>

<main>
  {#if error}
    <p class="notice" role="alert">
      {error}
      <button class="quiet" onclick={load}>Reload</button>
    </p>
  {/if}

  {#if loadedMonth === month}
    {#each visible as job (`${job.id} ${loadedMonth}`)}
      <JobCard
        {job}
        {month}
        onentry={applyEntry}
        onlost={reportLostSave}
        onedit={() => (dialog = { job })}
      />
    {:else}
      <div class="empty">
        {#if hiddenArchived}
          <h2>No active jobs this month</h2>
          <p>Add a job, or show the archived ones to restore them.</p>
        {:else}
          <h2>Add your first job</h2>
          <p>Give it a name and an hourly rate. Then enter your hours each month and tick it off when the money arrives.</p>
        {/if}
        <button class="primary" onclick={() => (dialog = { job: null })}>Add job</button>
      </div>
    {/each}

    {#if visible.length}
      <button class="add-job" onclick={() => (dialog = { job: null })}>Add new job</button>
    {/if}

    {#if hiddenArchived}
      <label class="archived-toggle">
        <input type="checkbox" bind:checked={showArchived} />
        Show archived ({hiddenArchived})
      </label>
    {/if}
  {/if}
</main>

<footer>
  <span>{email}</span>
  <a class="quiet" href="https://tickmypay.com/privacy">Privacy</a>
  <button class="quiet" onclick={exportData}>Export my data</button>
  <button class="quiet" onclick={() => leave(api.signOut, '')}>Sign out</button>
  <button class="quiet danger" onclick={deleteAccount}>Delete account</button>
</footer>

{#if dialog}
  <JobDialog job={dialog.job} onclose={() => (dialog = null)} onchanged={load} />
{/if}

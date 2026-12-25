<script lang="ts">
  import { payoutCents, type Deduction, type Entry, type Job, type SavedMonth } from '../shared/money.ts'
  import * as api from './api.ts'
  import { formatMoney, formatMonth } from './format.ts'

  type Props = {
    job: Job
    month: string
    deductions: Deduction[]
    onclose: () => void
    onapplied: (count: number) => void
  }
  let { job, month, deductions, onclose, onapplied }: Props = $props()

  let months = $state<SavedMonth[] | null>(null)
  let selected = $state<string[]>([])
  let error = $state('')
  let busy = $state(false)

  const changeable = $derived((months ?? []).filter(({ entry }) => !isSame(entry)).map((saved) => saved.month))
  const allSelected = $derived(selected.length === changeable.length)

  function open(element: HTMLDialogElement) {
    element.showModal()
  }

  const names = (list: Deduction[]) => list.map(({ name }) => name).join(', ')

  function isSame(entry: Entry): boolean {
    return JSON.stringify(entry.deductions) === JSON.stringify(deductions)
  }

  function effect(entry: Entry): string {
    if (isSame(entry)) return 'Already has these deductions'
    const effects = []
    if (entry.deductions.length) effects.push(`Replaces ${names(entry.deductions)}.`)
    if (entry.checked) effects.push('Clears “Received in bank”.')
    return effects.join(' ')
  }

  async function load() {
    try {
      months = await api.listPreviousMonths(job.id, month)
      // Months that would lose something are left for the user to select.
      selected = months.filter(({ entry }) => !entry.deductions.length && !entry.checked).map((saved) => saved.month)
    } catch (cause) {
      error = (cause as Error).message
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    error = ''
    busy = true
    try {
      await api.applyDeductions(job.id, month, selected)
      onapplied(selected.length)
      onclose()
    } catch (cause) {
      error = (cause as Error).message
    } finally {
      busy = false
    }
  }

  void load()
</script>

<dialog {@attach open} {onclose} aria-labelledby="previous-title">
  <form onsubmit={submit}>
    <h2 id="previous-title">Apply to previous months</h2>
    {#if months?.length}
      <p>
        The selected months of {job.name} get the deductions of {formatMonth(month)}: {names(deductions)}.
      </p>
      {#if changeable.length > 1}
        <div>
          <button type="button" class="quiet" onclick={() => (selected = allSelected ? [] : changeable)}>
            {allSelected ? 'Select none' : 'Select all'}
          </button>
        </div>
      {/if}
      <ul class="months">
        {#each months as { month: target, entry } (target)}
          <li>
            <label>
              <input type="checkbox" value={target} bind:group={selected} disabled={isSame(entry)} />
              <span>{formatMonth(target)}</span>
              <span class="amount">
                {formatMoney(payoutCents(entry))}
                {#if !isSame(entry)}→ {formatMoney(payoutCents({ ...entry, deductions }))}{/if}
              </span>
              {#if effect(entry)}<span class="hint">{effect(entry)}</span>{/if}
            </label>
          </li>
        {/each}
      </ul>
    {:else if months}
      <p>{job.name} has no saved hours before {formatMonth(month)}.</p>
    {/if}
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      {#if changeable.length}
        <button class="primary" disabled={busy || !selected.length}>
          Apply to {selected.length}
          {selected.length === 1 ? 'month' : 'months'}
        </button>
      {/if}
      <button type="button" class="quiet" onclick={onclose}>{changeable.length ? 'Cancel' : 'Close'}</button>
    </div>
  </form>
</dialog>

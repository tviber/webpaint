<script lang="ts" generics="Value extends string | number">
  import { ChevronDown } from '@lucide/svelte'

  let { label, options, value = $bindable(), name, id, disabled = false, compact = false, stretch = false }: {
    label: string
    options: readonly { value: Value; label: string; disabled?: boolean }[]
    value: Value
    name?: string
    id?: string
    disabled?: boolean
    compact?: boolean
    stretch?: boolean
  } = $props()
</script>

<span class="field-select" class:compact class:stretch>
  <select aria-label={label} title={label} {name} {id} {disabled} bind:value>
    {#each options as option (option.value)}
      <option value={option.value} disabled={option.disabled}>{option.label}</option>
    {/each}
  </select>
  <span class="chevron" aria-hidden="true"><ChevronDown size={13} strokeWidth={1.8}/></span>
</span>

<style>
  .field-select {
    --control-height:var(--field-height,32px);
    position:relative; display:inline-grid;
    min-inline-size:0; max-inline-size:100%;
  }
  .compact { --control-height:var(--field-height-compact,31px); }
  .stretch, .stretch select { inline-size:100%; }
  select {
    appearance:none;
    min-inline-size:0; min-block-size:var(--control-height);
    padding:3px 26px 3px 8px;
    border:1px solid var(--line); border-radius:var(--field-radius,5px);
    background:var(--paper); color:var(--ink); cursor:pointer;
    font-size:13px; font-variant-numeric:tabular-nums;
    white-space:nowrap; text-overflow:ellipsis;
  }
  .compact select { font-size:12px; min-inline-size:60px; }
  select:hover:not(:disabled) { background:var(--hover); }
  select:focus {
    border-color:var(--focus);
    outline:1px solid transparent;
    outline-offset:0;
  }
  select:disabled {
    color:var(--muted); background:var(--hover); cursor:default;
  }
  .chevron {
    position:absolute; right:7px; top:50%;
    display:grid; place-items:center;
    color:var(--muted); transform:translateY(-50%); pointer-events:none;
  }
  .field-select:has(select:open) .chevron { transform:translateY(-50%) rotate(180deg); }
  @supports (appearance:base-select) and selector(::picker(select)) {
    select,select::picker(select) { appearance:base-select; }
    select::picker-icon { content:none; }
    select::picker(select) {
      margin-top:4px; padding:3px;
      border:1px solid var(--line); border-radius:7px;
      background:var(--paper); color:var(--ink);
      box-shadow:0 3px 12px #18233414;
    }
    option {
      min-block-size:28px; gap:8px;
      padding:4px 7px; border-radius:4px;
      font:inherit;
    }
    option:checked { color:var(--blue); background:var(--tint); }
    option:hover:not(:disabled),option:focus-visible { background:var(--hover); }
    option::checkmark { order:1; margin-left:auto; }
  }
  @media (forced-colors:active) {
    select:focus { border-color:Highlight; outline-color:Highlight; }
    .chevron { color:ButtonText; }
  }
</style>

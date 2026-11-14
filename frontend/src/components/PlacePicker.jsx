import { useEffect, useMemo, useRef, useState } from 'react'

const DEFAULT_GROUPS = [
  { kind: 'country', label: 'Country' },
  { kind: 'region', label: 'Regions' },
  { kind: 'province', label: 'Provinces' },
]

// Lowercase and strip accents so "emilia" finds "Emília" and "forli" finds "Forlì".
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

// Dropdown with a search box inside. Options: { id, name, kind, parent? },
// listed under the `groups` they belong to (by kind).
export default function PlacePicker({
  options,
  value,
  onChange,
  disabled,
  groups = DEFAULT_GROUPS,
  placeholder = 'Choose a place',
  searchPlaceholder = 'Search…',
  id = 'picker',
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef(null)
  const search = useRef(null)
  const list = useRef(null)

  const selected = options.find((o) => o.id === value)

  const filtered = useMemo(() => {
    const q = norm(query.trim())
    const match = (o) => !q || norm(o.name).includes(q) || (o.parent && norm(o.parent).includes(q))
    return groups.map((g) => ({ ...g, items: options.filter((o) => o.kind === g.kind && match(o)) })).filter((g) => g.items.length)
  }, [options, query, groups])
  const flat = useMemo(() => filtered.flatMap((g) => g.items), [filtered])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(Math.max(0, options.findIndex((o) => o.id === value)))
    requestAnimationFrame(() => search.current?.focus())
    const onDown = (e) => !root.current?.contains(e.target) && setOpen(false)
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setActive(0), [query])

  // Keep the highlighted option in view while using the arrow keys.
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  function pick(o) {
    onChange(o.id)
    setOpen(false)
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(flat.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (flat[active]) pick(flat[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  let index = -1
  return (
    <div className="picker" ref={root}>
      <button
        type="button"
        className="picker-button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span>{selected ? selected.name : placeholder}</span>
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div className="picker-pop">
          <div className="picker-search">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M16 16l4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={searchPlaceholder}
              aria-label="Search places"
              aria-controls={`${id}-list`}
              aria-activedescendant={flat[active] ? `${id}-opt-${flat[active].id}` : undefined}
            />
          </div>
          <ul className="picker-list" id={`${id}-list`} role="listbox" ref={list}>
            {filtered.map((g) => (
              <li key={g.kind} role="presentation">
                <div className="picker-group">{g.label} <span>{g.items.length}</span></div>
                <ul role="group" aria-label={g.label}>
                  {g.items.map((o) => {
                    index += 1
                    const i = index
                    return (
                      <li
                        key={o.id}
                        id={`${id}-opt-${o.id}`}
                        data-index={i}
                        role="option"
                        aria-selected={o.id === value}
                        className={`${i === active ? 'active' : ''} ${o.id === value ? 'selected' : ''}`}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => pick(o)}
                      >
                        <span>{o.name}</span>
                        {o.parent && <small>{o.parent}</small>}
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
            {!flat.length && <li className="picker-empty">No place matches “{query}”</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

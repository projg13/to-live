interface SearchBarProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  countLabel?: string
  className?: string
  compact?: boolean
}

export default function SearchBar({
  value,
  onChange,
  placeholder = 'Search…',
  countLabel,
  className = '',
  compact = false,
}: SearchBarProps) {
  return (
    <div className={`relative flex items-center min-w-0 ${className}`}>
      <svg
        className={`pointer-events-none absolute left-3 text-slate-500 ${
          compact ? 'w-3.5 h-3.5' : 'w-4 h-4'
        }`}
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={2}
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M21 21l-4.35-4.35m1.85-5.15a7 7 0 11-14 0 7 7 0 0114 0z"
        />
      </svg>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={`w-full bg-slate-950 border border-slate-800 rounded-xl text-slate-200 placeholder:text-slate-500 focus:ring-2 focus:ring-cyan-500/20 focus:border-cyan-700/50 focus:outline-none ${
          compact
            ? 'text-[11px] pl-8 pr-16 py-1.5'
            : 'text-xs pl-9 pr-20 py-2'
        }`}
      />
      <div className="absolute right-2 flex items-center gap-1">
        {countLabel && value.trim() !== '' && (
          <span className="text-[10px] font-mono text-slate-400 bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded-md pointer-events-none">
            {countLabel}
          </span>
        )}
        {value !== '' && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear search"
            title="Clear search"
            className="text-slate-400 hover:text-slate-100 p-0.5 rounded hover:bg-slate-800 transition-colors cursor-pointer text-xs leading-none"
          >
            ✕
          </button>
        )}
      </div>
    </div>
  )
}

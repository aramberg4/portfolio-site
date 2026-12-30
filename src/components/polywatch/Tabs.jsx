import React, { useRef } from 'react';

const tabId = (id) => `polywatch-tab-${id}`;
const panelId = (id) => `polywatch-panel-${id}`;

export const TabList = ({ tabs, active, onSelect }) => {
  const refs = useRef({});

  const onKeyDown = (e) => {
    const i = tabs.findIndex((t) => t.id === active);
    const next = {
      ArrowRight: (i + 1) % tabs.length,
      ArrowLeft: (i - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onSelect(tabs[next].id);
    refs.current[tabs[next].id]?.focus();
  };

  return (
    <div role="tablist" aria-label="Dashboard sections" onKeyDown={onKeyDown} className="mb-6 flex gap-1 overflow-x-auto border-b border-gray-700">
      {tabs.map((t) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => { refs.current[t.id] = el; }}
            type="button"
            role="tab"
            id={tabId(t.id)}
            aria-selected={selected}
            aria-controls={panelId(t.id)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(t.id)}
            className={`whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-400
              ${selected ? 'border-blue-400 text-white' : 'border-transparent text-gray-400 hover:text-gray-200'}`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
};

/** Stays mounted while hidden, so switching back keeps its data and state. */
export const TabPanel = ({ id, active, children }) => (
  <div role="tabpanel" id={panelId(id)} aria-labelledby={tabId(id)} hidden={id !== active}>
    {children}
  </div>
);

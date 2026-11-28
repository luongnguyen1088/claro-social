'use client';

import React, { FC, useCallback, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { uniqBy } from 'lodash';
import { useClickOutside } from '@mantine/hooks';
import { useCalendar } from '@gitroom/frontend/components/launches/calendar.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { FilterIcon } from '@gitroom/frontend/components/ui/icons';

export const SelectChannels: FC<{
  list?: boolean;
}> = ({ list }) => {
  const { integrations, customer, selectedChannels, setSelectedChannels } =
    useCalendar();
  const t = useT();
  const [pos, setPos] = useState<any>({});
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const ref = useClickOutside(() => {
    if (open) {
      setOpen(false);
    }
  });

  const channels = useMemo(
    () => integrations.filter((i) => !customer || i.customer?.id === customer),
    [integrations, customer]
  );

  const selectedIds = selectedChannels ?? channels.map((c) => c.id);
  const allSelected = channels.every((c) => selectedIds.includes(c.id));

  const openClose = useCallback(() => {
    if (open) {
      setOpen(false);
      return;
    }

    const { x, y, height } = ref.current?.getBoundingClientRect();
    setPos({ top: y + height, left: Math.min(x, window.innerWidth - 270) });
    setOpen(true);
  }, [open]);

  const toggleAll = useCallback(() => {
    setSelectedChannels(allSelected ? [] : null);
  }, [allSelected]);

  const toggle = useCallback(
    (id: string) => () => {
      const next = selectedIds.includes(id)
        ? selectedIds.filter((s) => s !== id)
        : [...selectedIds, id];
      setSelectedChannels(next.length === channels.length ? null : next);
    },
    [selectedIds, channels]
  );

  if (channels.length <= 1) {
    return null;
  }

  const options = (
    <div className="flex flex-col gap-1">
      {list && uniqBy(integrations, (i) => i.customer?.id).length > 1 && (
        <div className="px-2 text-sm font-semibold text-newTableText">
          {t('channels', 'Channels')}
        </div>
      )}
      <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm font-semibold transition-colors duration-150 hover:bg-boxHover motion-reduce:transition-none">
        <input
          type="checkbox"
          checked={allSelected}
          onChange={toggleAll}
          className="size-4 shrink-0 accent-[var(--color-custom45)]"
        />
        {t('select_all', 'Select all')}
      </label>
      {channels.map((channel) => (
        <label
          key={channel.id}
          className="flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm transition-colors duration-150 hover:bg-boxHover motion-reduce:transition-none"
        >
          <input
            type="checkbox"
            checked={selectedIds.includes(channel.id)}
            onChange={toggle(channel.id)}
            className="size-4 shrink-0 accent-[var(--color-custom45)]"
          />
          <span className="relative size-7 shrink-0">
            <img
              className="size-7 rounded-full"
              src={channel.picture || '/no-picture.jpg'}
              alt=""
            />
            <img
              className="absolute -bottom-0.5 -end-0.5 size-3.5 rounded border border-newTableBorder bg-newBgColorInner"
              src={`/icons/platforms/${channel.identifier}.${
                channel.identifier === 'youtube' ? 'svg' : 'png'
              }`}
              alt=""
            />
          </span>
          <span className="min-w-0 truncate" title={channel.name}>
            {channel.name}
          </span>
        </label>
      ))}
    </div>
  );

  if (list) return options;

  return (
    <div
      className="relative z-[500]"
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={t('select_channels_tooltip', 'Select Channels')}
        aria-expanded={open}
        title={t('select_channels_tooltip', 'Select Channels')}
        onClick={openClose}
        className={clsx(
          'flex min-h-10 cursor-pointer items-center rounded-lg border px-3 transition-colors duration-150 hover:bg-boxHover motion-reduce:transition-none',
          open || !allSelected
            ? 'border-btnPrimary bg-boxFocused text-[var(--accent-foreground)]'
            : 'border-newTableBorder'
        )}
      >
        <FilterIcon />
      </button>
      {open && (
        <div
          style={pos}
          className="fixed max-h-80 w-[min(250px,calc(100vw-1rem))] overflow-y-auto rounded-lg border border-newTableBorder bg-newBgColorInner p-2 shadow-sm"
        >
          {options}
        </div>
      )}
    </div>
  );
};

'use client';

import {
  CalendarContext,
  useCalendar,
  ListStateFilter,
} from '@gitroom/frontend/components/launches/calendar.context';
import clsx from 'clsx';
import { ReactNode, useCallback, useMemo, useState } from 'react';
import { SelectCustomer } from '@gitroom/frontend/components/launches/select.customer';
import { SelectChannels } from '@gitroom/frontend/components/launches/select.channels';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { State } from '@prisma/client';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import { newDayjs } from '@gitroom/frontend/components/layout/set.timezone';
import { BottomSheet } from '@gitroom/frontend/components/ui/bottom.sheet.component';
import { FilterIcon } from '@gitroom/frontend/components/ui/icons';

// Helper function to get start and end dates based on display type
function getDateRange(
  display: 'day' | 'week' | 'month' | 'list',
  referenceDate?: string
) {
  const date = referenceDate ? newDayjs(referenceDate) : newDayjs();

  switch (display) {
    case 'day':
      return {
        startDate: date.format('YYYY-MM-DD'),
        endDate: date.format('YYYY-MM-DD'),
      };
    case 'week':
      return {
        startDate: date.startOf('isoWeek').format('YYYY-MM-DD'),
        endDate: date.endOf('isoWeek').format('YYYY-MM-DD'),
      };
    case 'month':
      return {
        startDate: date.startOf('month').format('YYYY-MM-DD'),
        endDate: date.endOf('month').format('YYYY-MM-DD'),
      };
    case 'list':
      return {
        startDate: date.format('YYYY-MM-DD'),
        endDate: date.format('YYYY-MM-DD'),
      };
  }
}

const control =
  'min-h-[40px] max-w-full rounded-lg border border-newTableBorder bg-newBgColorInner px-3 text-sm text-btnText';
const interactive =
  'cursor-pointer transition-colors duration-150 motion-reduce:transition-none hover:bg-boxHover active:bg-newColColor disabled:cursor-default disabled:opacity-50';

export function usePostStatusLabels() {
  const t = useT();
  return {
    DRAFT: t('draft', 'Draft'),
    QUEUE: t('queued', 'Queued'),
    PUBLISHED: t('published', 'Published'),
    ERROR: t('calendar_post_error', 'Error'),
  };
}

export const Filters = ({ children }: { children: ReactNode }) => {
  const calendar = useCalendar();
  const t = useT();
  const [filtersOpen, setFiltersOpen] = useState(false);

  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<State | ''>('');
  const [tagId, setTagId] = useState('');
  const statusLabels = usePostStatusLabels();

  const start = newDayjs(calendar.startDate);
  const end = newDayjs(calendar.endDate);
  const dateLabel =
    calendar.display === 'month'
      ? start.format('MMMM YYYY')
      : calendar.display === 'week'
      ? `${start.format('L')} – ${end.format('L')}`
      : start.format('ddd, L');

  const display = calendar.display as 'day' | 'week' | 'month' | 'list';
  const setView = (view: typeof display) => {
    if (view === 'list' && display === view) return;
    const range = getDateRange(view);
    if (
      display === view &&
      calendar.startDate === range.startDate &&
      calendar.endDate === range.endDate
    )
      return;
    calendar.setFilters({
      ...range,
      display: view,
      customer: calendar.customer,
    });
  };

  const setCustomer = (customer: string) => {
    if (calendar.customer === customer) return;
    calendar.setFilters({
      startDate: calendar.startDate,
      endDate: calendar.endDate,
      display,
      customer,
    });
  };

  const moveDate = (direction: number) => {
    if (display === 'list') return;
    const nextStart = start.add(direction, display);
    calendar.setFilters({
      ...getDateRange(display, nextStart.format('YYYY-MM-DD')),
      display,
      customer: calendar.customer,
    });
  };

  const isListView = calendar.display === 'list';

  const listStateOptions: { value: ListStateFilter; label: string }[] = [
    { value: 'all', label: t('all', 'All') },
    { value: 'scheduled', label: t('scheduled', 'Scheduled') },
    { value: 'draft', label: t('draft', 'Draft') },
    { value: 'published', label: t('published', 'Published') },
  ];

  const previousPage = useCallback(() => {
    if (calendar.listPage > 0) {
      calendar.setListPage(calendar.listPage - 1);
    }
  }, [calendar]);

  const nextPage = useCallback(() => {
    if (calendar.listPage < calendar.listTotalPages - 1) {
      calendar.setListPage(calendar.listPage + 1);
    }
  }, [calendar]);

  const tags = useMemo(() => {
    const options = new Map<string, string>();
    for (const post of calendar.posts) {
      for (const { tag } of post.tags) options.set(tag.id, tag.name);
    }
    return options;
  }, [calendar.posts]);
  const search = query.trim().toLocaleLowerCase();
  const filtered = Boolean(search || status || tagId);
  const posts = useMemo(() => {
    if (isListView || !filtered) return calendar.posts;
    return calendar.posts.filter(
      (post) =>
        (!status || post.state === status) &&
        (!tagId || post.tags.some(({ tag }) => tag.id === tagId)) &&
        (!search ||
          stripHtmlValidation('none', post.content || '', false, true, false)
            .toLocaleLowerCase()
            .includes(search))
    );
  }, [calendar.posts, filtered, isListView, search, status, tagId]);

  const views = [
    { value: 'day', label: t('day', 'Day'), select: () => setView('day') },
    { value: 'week', label: t('week', 'Week'), select: () => setView('week') },
    {
      value: 'month',
      label: t('month', 'Month'),
      select: () => setView('month'),
    },
    { value: 'list', label: t('list', 'List'), select: () => setView('list') },
  ];
  const customerControl = {
    customer: calendar.customer as string,
    onChange: setCustomer,
    integrations: calendar.integrations,
  };

  return (
    <>
      <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-newTableBorder bg-newBgColorInner p-2.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <div className="flex max-w-full min-w-0 items-center gap-1">
              {([false, true] as const).map((forward) => (
                <button
                  key={String(forward)}
                  type="button"
                  aria-label={
                    forward ? t('next', 'Next') : t('previous', 'Previous')
                  }
                  disabled={
                    isListView &&
                    (forward
                      ? calendar.listPage >= calendar.listTotalPages - 1
                      : calendar.listPage === 0)
                  }
                  onClick={
                    isListView
                      ? forward
                        ? nextPage
                        : previousPage
                      : () => moveDate(forward ? 1 : -1)
                  }
                  className={clsx(
                    control,
                    interactive,
                    'grid w-9 shrink-0 place-items-center px-0'
                  )}
                >
                  <svg
                    aria-hidden="true"
                    width="8"
                    height="12"
                    viewBox="0 0 8 12"
                    fill="none"
                    className={clsx(
                      'shrink-0',
                      forward ? 'rotate-180 rtl:rotate-0' : 'rtl:rotate-180'
                    )}
                  >
                    <path
                      d="M6.5 11L1.5 6L6.5 1"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              ))}
            </div>
            {!isListView && (
              <button
                type="button"
                onClick={() => setView(display)}
                className={clsx(
                  control,
                  interactive,
                  'whitespace-nowrap font-medium'
                )}
              >
                {t('today', 'Today')}
              </button>
            )}
            <span
              aria-live="polite"
              className="min-w-0 max-w-full truncate px-1 text-sm font-semibold tabular-nums"
              title={isListView ? undefined : dateLabel}
            >
              {isListView ? (
                <>
                  {t('page', 'Page')} {calendar.listPage + 1} {t('of', 'of')}{' '}
                  {Math.max(1, calendar.listTotalPages)}
                </>
              ) : (
                dateLabel
              )}
            </span>
          </div>
          <div
            role="group"
            aria-label={t('calendar_view', 'Calendar view')}
            className="flex max-w-full flex-wrap gap-1 rounded-lg bg-btnSimple p-1"
          >
            {views.map(({ value, label, select }) => (
              <button
                key={value}
                type="button"
                aria-pressed={calendar.display === value}
                onClick={select}
                className={clsx(
                  interactive,
                  'min-h-8 min-w-0 truncate rounded-md px-2.5 text-sm font-medium',
                  calendar.display === value &&
                    'bg-newBgColorInner text-[var(--accent-foreground)] ring-1 ring-inset ring-newTableBorder'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-newTableBorder pt-2">
          <div className="contents mobile:hidden">
            <SelectCustomer {...customerControl} />
            <SelectChannels />
          </div>
          {calendar.integrations.length > 1 && (
            <button
              type="button"
              aria-label={t('select_channels', 'Select Channels')}
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(true)}
              className={clsx(
                control,
                interactive,
                'hidden mobile:flex shrink-0 items-center',
                (calendar.selectedChannels || calendar.customer) &&
                  'border-btnPrimary bg-boxFocused text-[var(--accent-foreground)]'
              )}
            >
              <FilterIcon />
            </button>
          )}
          {isListView ? (
            <select
              aria-label={t('status', 'Status')}
              value={calendar.listState}
              onChange={(event) =>
                calendar.setListState(event.target.value as ListStateFilter)
              }
              className={clsx(control, interactive)}
            >
              {listStateOptions.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input
                type="search"
                aria-label={t('calendar_search_posts', 'Search posts')}
                placeholder={t('calendar_search_posts', 'Search posts')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className={clsx(
                  control,
                  'min-w-0 flex-[1_1_9rem] sm:max-w-56 placeholder:text-textItemBlur'
                )}
              />
              <select
                aria-label={t('status', 'Status')}
                value={status}
                onChange={(event) =>
                  setStatus(event.target.value as State | '')
                }
                className={clsx(control, interactive, 'min-w-0')}
              >
                <option value="">
                  {t('calendar_all_statuses', 'All statuses')}
                </option>
                {Object.entries(statusLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('tags', 'Tags')}
                value={tagId}
                onChange={(event) => setTagId(event.target.value)}
                className={clsx(
                  control,
                  interactive,
                  'min-w-0 max-w-[12rem] truncate'
                )}
              >
                <option value="">{t('calendar_all_tags', 'All tags')}</option>
                {tagId && !tags.has(tagId) && (
                  <option value={tagId}>
                    {t('calendar_selected_tag', 'Selected tag')}
                  </option>
                )}
                {Array.from(tags, ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              {filtered && (
                <button
                  type="button"
                  className={clsx(control, interactive)}
                  onClick={() => {
                    setQuery('');
                    setStatus('');
                    setTagId('');
                  }}
                >
                  {t('calendar_clear_filters', 'Clear filters')}
                </button>
              )}
            </>
          )}
        </div>
      </div>
      {filtersOpen && (
        <BottomSheet
          title={t('select_channels', 'Select Channels')}
          onClose={() => setFiltersOpen(false)}
          button={{
            label: t('done', 'Done'),
            onClick: () => setFiltersOpen(false),
          }}
        >
          <SelectCustomer {...customerControl} list />
          <SelectChannels list />
        </BottomSheet>
      )}
      {!isListView &&
        !calendar.loading &&
        !posts.length &&
        (filtered || calendar.selectedChannels) && (
          <p
            role="status"
            className="rounded-lg border border-newTableBorder bg-newBgColorInner px-3 py-2 text-sm text-newTableText"
          >
            {t('calendar_no_matching_posts', 'No posts match these filters.')}
          </p>
        )}
      <CalendarContext.Provider
        value={posts === calendar.posts ? calendar : { ...calendar, posts }}
      >
        {children}
      </CalendarContext.Provider>
    </>
  );
};

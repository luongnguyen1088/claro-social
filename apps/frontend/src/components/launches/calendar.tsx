'use client';

import React, {
  FC,
  Fragment,
  memo,
  useCallback,
  useMemo,
  useState,
} from 'react';
import {
  CalendarContext,
  useCalendar,
  useNow,
} from '@gitroom/frontend/components/launches/calendar.context';
import dayjs from 'dayjs';
import 'dayjs/locale/en';
import 'dayjs/locale/he';
import 'dayjs/locale/ru';
import 'dayjs/locale/zh';
import 'dayjs/locale/fr';
import 'dayjs/locale/es';
import 'dayjs/locale/pt';
import 'dayjs/locale/de';
import 'dayjs/locale/it';
import 'dayjs/locale/ja';
import 'dayjs/locale/ko';
import 'dayjs/locale/ar';
import 'dayjs/locale/tr';
import 'dayjs/locale/vi';
import localizedFormat from 'dayjs/plugin/localizedFormat';
import { useModals } from '@gitroom/frontend/components/layout/new-modal';
import clsx from 'clsx';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { ExistingDataContextProvider } from '@gitroom/frontend/components/launches/helpers/use.existing.data';
import { useDrag, useDrop } from 'react-dnd';
import { Integration, Post, State, Tags } from '@prisma/client';
import { useAddProvider } from '@gitroom/frontend/components/launches/add.provider.component';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { timer } from '@gitroom/helpers/utils/timer';
import { useUser } from '@gitroom/frontend/components/layout/user.context';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';
import { groupBy, sortBy } from 'lodash';
import SafeImage from '@gitroom/react/helpers/safe.image';
import { extend } from 'dayjs';
import { isUSCitizen } from './helpers/isuscitizen.utils';
import { StatisticsModal } from '@gitroom/frontend/components/launches/statistics';
import { MissingReleaseModal } from '@gitroom/frontend/components/launches/missing-release.modal';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import i18next from 'i18next';
import { AddEditModal } from '@gitroom/frontend/components/new-launch/add.edit.modal';
import { CreationMethodBadge } from '@gitroom/frontend/components/launches/creation.method.badge';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { useVariables } from '@gitroom/react/helpers/variable.context';
import copy from 'copy-to-clipboard';
import { stripHtmlValidation } from '@gitroom/helpers/utils/strip.html.validation';
import {
  fromUtc,
  newDayjs,
} from '@gitroom/frontend/components/layout/set.timezone';
import { Button } from '@gitroom/react/form/button';
import { Menu } from '@mantine/core';
import { usePostStatusLabels } from './filters';

// Extend dayjs with necessary plugins
extend(isSameOrAfter);
extend(isSameOrBefore);
extend(localizedFormat);

// Initialize language
const updateDayjsLocale = () => {
  const currentLanguage = i18next.resolvedLanguage || 'en';
  dayjs.locale(currentLanguage);
};

// Set dayjs locale whenever i18next language changes
i18next.on('languageChanged', () => {
  updateDayjsLocale();
});

// Initial setup
updateDayjsLocale();

const convertTimeFormatBasedOnLocality = (time: number) => {
  if (isUSCitizen()) {
    return `${time % 12 || 12}:00 ${time >= 12 ? 'PM' : 'AM'}`;
  } else {
    return `${time}:00`;
  }
};

export const hours = Array.from(
  {
    length: 24,
  },
  (_, i) => i
);

// The current time badge at the start of the now line
const NowTime: FC<{ time: string }> = ({ time }) => (
  <div className="rounded-[6px] bg-customColor45 px-[6px] text-[12px] leading-[20px] font-[500] text-white whitespace-nowrap">
    {time}
  </div>
);

const WeekNowTime = () => {
  const now = useNow();
  return (
    <div
      className="pointer-events-none absolute end-0 -translate-y-1/2"
      style={{ top: `${(now.minute() / 60) * 100}%` }}
    >
      <NowTime time={now.format(isUSCitizen() ? 'h:mm A' : 'H:mm')} />
    </div>
  );
};

// Current time line across the week. It ticks on its own so the grid doesn't
// re-render every minute. An absolute grid child is placed inside the grid area
// it names, here the current hour row (after the header row).
const WeekNowLine: FC<{ days: dayjs.Dayjs[] }> = ({ days }) => {
  const now = useNow();
  const todayIndex = days.findIndex((day) => day.isSame(now, 'day'));
  if (todayIndex === -1) {
    return null;
  }

  const gridRow = `${now.hour() + 2} / ${now.hour() + 3}`;
  const top = `${(now.minute() / 60) * 100}%`;
  return (
    <>
      {/* a piece per day, so nothing shows through the gaps of the sticky header */}
      {days.map((day, index) => (
        <div
          key={day.format('YYYY-MM-DD')}
          className="absolute start-0 end-0 h-0 flex items-center z-[15] pointer-events-none"
          style={{ gridColumn: `${index + 2} / ${index + 3}`, gridRow, top }}
        >
          {index === todayIndex ? (
            <>
              <div className="w-[3px] h-[12px] rounded-full bg-btnPrimary" />
              <div className="flex-1 h-[2px] bg-btnPrimary" />
            </>
          ) : (
            <div className="flex-1 h-px bg-btnPrimary opacity-40" />
          )}
        </div>
      ))}
    </>
  );
};

// Current time line between the slots of the day view, as tall as the slot's bottom margin
const DayNowLine: FC<{ now: dayjs.Dayjs; className?: string }> = ({
  now,
  className,
}) => (
  <div
    className={clsx(
      'flex items-center h-[20px] shrink-0 pointer-events-none',
      className
    )}
  >
    {/* same format as the slot labels */}
    <NowTime time={now.format(isUSCitizen() ? 'hh:mm A' : 'LT')} />
    <div className="flex-1 h-[2px] bg-btnPrimary" />
  </div>
);

// Shared hook for post actions (edit, delete, statistics)
const usePostActions = (onMutate?: () => void) => {
  const t = useT();
  const fetch = useFetch();
  const modal = useModals();
  const toaster = useToaster();
  const { integrations, reloadCalendarView } = useCalendar();

  const mutate = useCallback(() => {
    reloadCalendarView();
    onMutate?.();
  }, [reloadCalendarView, onMutate]);

  const editPost = useCallback(
    (loadPost: any, isDuplicate?: boolean) => async () => {
      const post = {
        ...loadPost,
        publishDate: loadPost.actualDate || loadPost.publishDate,
      };

      const data = await (await fetch(`/posts/group/${post.group}`)).json();
      if (!data?.posts?.length) {
        toaster.show(t('post_not_found', 'Post not found'), 'warning');
        mutate();
        return;
      }
      const date = !isDuplicate
        ? null
        : (await (await fetch('/posts/find-slot')).json()).date;
      const publishDate = fromUtc(date || data.posts[0].publishDate);
      const ExistingData = !isDuplicate
        ? ExistingDataContextProvider
        : Fragment;
      modal.openModal({
        id: 'add-edit-modal',
        closeOnClickOutside: false,
        removeLayout: true,
        closeOnEscape: false,
        withCloseButton: false,
        askClose: true,
        fullScreen: true,
        classNames: {
          modal: 'w-[100%] max-w-[1400px] text-textColor',
        },
        children: (
          <ExistingData value={data}>
            <AddEditModal
              {...(isDuplicate
                ? {
                    onlyValues: data.posts.map(
                      ({ image, settings, content }: any) => ({
                        image,
                        settings,
                        content,
                      })
                    ),
                  }
                : {})}
              allIntegrations={integrations.map((p) => ({ ...p }))}
              reopenModal={editPost(post)}
              mutate={mutate}
              integrations={
                isDuplicate
                  ? integrations
                  : integrations
                      .slice(0)
                      .filter((f) => f.id === data.integration)
                      .map((p) => ({
                        ...p,
                        picture: data.integrationPicture,
                      }))
              }
              date={publishDate}
            />
          </ExistingData>
        ),
        size: '80%',
        title: ``,
      });
    },
    [integrations, fetch, modal, mutate, toaster, t]
  );

  const copyDebugJson = useCallback(
    (post: any) => () => {
      modal.openModal({
        title: t('copy_debug_json', 'Copy Debug JSON'),
        closeOnClickOutside: true,
        closeOnEscape: true,
        withCloseButton: true,
        classNames: {
          modal: 'w-[100%] max-w-[500px]',
        },
        children: <DebugJsonModal post={post} />,
      });
    },
    [modal, t]
  );

  const deletePost = useCallback(
    (post: any) => async () => {
      if (
        !(await deleteDialog(
          t(
            'are_you_sure_you_want_to_delete_post',
            'Are you sure you want to delete post?'
          ),
          undefined,
          undefined,
          undefined,
          true
        ))
      ) {
        return;
      }

      await fetch(`/posts/${post.group}`, {
        method: 'DELETE',
      });

      toaster.show(
        t('post_deleted_successfully', 'Post deleted successfully'),
        'success'
      );

      mutate();
    },
    [toaster, t, fetch, mutate]
  );

  const openStatistics = useCallback(
    (id: string) => () => {
      modal.openModal({
        title: t('statistics', 'Statistics'),
        closeOnClickOutside: true,
        closeOnEscape: true,
        withCloseButton: true,
        classNames: {
          modal: 'w-[100%] max-w-[1400px]',
        },
        children: <StatisticsModal postId={id} />,
        size: '80%',
      });
    },
    [modal, t]
  );

  const openMissingRelease = useCallback(
    (id: string) => () => {
      modal.openModal({
        title: t('connect_post', 'Connect Post'),
        closeOnClickOutside: true,
        closeOnEscape: true,
        withCloseButton: true,
        classNames: {
          modal: 'w-[100%] max-w-[800px]',
        },
        children: (
          <MissingReleaseModal postId={id} onSuccess={mutate} />
        ),
        size: '60%',
      });
    },
    [modal, t, mutate]
  );

  const openPost = useCallback(
    (post: Post) => async () => {
      // opened before the request so popup blockers still see the click
      const tab = window.open('', '_blank');
      if (!tab) {
        return;
      }
      tab.opener = null;
      let release = {
        releaseURL: '',
        pending: true,
        unavailable: false,
        reconnect: false,
      };
      try {
        release = await Promise.race([
          fetch(`/posts/${post.id}/release-url`).then((r) => r.json()),
          timer(5000).then(() => release),
        ]);
      } catch (e) {}
      if (release.unavailable) {
        tab.close();
        toaster.show(
          t('post_has_no_public_link', 'This post has no public link'),
          'warning'
        );
        return;
      }
      if (release.reconnect) {
        tab.close();
        toaster.show(
          t(
            'post_link_reconnect_channel',
            'Reconnect this channel to open the post link'
          ),
          'warning'
        );
        return;
      }
      // the platform has not released the post link yet, or the request
      // failed or took too long
      if (release.pending) {
        tab.close();
        toaster.show(
          t(
            'post_link_not_ready',
            'The post link is not available yet, please try again in a minute'
          ),
          'warning'
        );
        return;
      }
      // multi-target posts (several subreddits / communities / channels)
      // join their URLs with commas: open the first one
      tab.location.href = (release.releaseURL || post.releaseURL).split(',')[0];
    },
    [fetch, toaster, t]
  );

  return { editPost, deletePost, copyDebugJson, openStatistics, openMissingRelease, openPost };
};

// A day view slot is a minute of the user's day, on the day in view
const slotDate = (startDate: string, time: number) =>
  newDayjs(startDate)
    .hour(Math.floor(time / 60))
    .minute(time % 60);

// One day view slot. Memoized, so the now line's minute tick doesn't re-render the slots
const DaySlotColumn: FC<{ option: any[]; startDate: string }> = memo(
  ({ option, startDate }) => {
    const calendar = useCalendar();
    return (
      <CalendarContext.Provider
        value={{
          ...calendar,
          integrations: option.flatMap((p) => p.integration).filter(Boolean),
        }}
      >
        <CalendarColumn getDate={slotDate(startDate, option[0].time)} />
      </CalendarContext.Provider>
    );
  }
);

export const DayView = () => {
  const calendar = useCalendar();
  const { integrations, loading, posts, postDates, startDate } = calendar;
  const t = useT();

  // Set dayjs locale based on current language
  const currentLanguage = i18next.resolvedLanguage || 'en';
  dayjs.locale(currentLanguage);

  const options = useMemo(() => {
    const day = newDayjs(startDate);
    // a recurring post comes with all its occurrences, only this day's make slots
    const createdPosts = posts
      .filter(
        (post) =>
          postDates.get(post).format('YYYY-MM-DD') === day.format('YYYY-MM-DD')
      )
      .map((post) => {
        const date = postDates.get(post);
        return {
          integration: [
            integrations.find((i) => i.id === post.integration.id)!,
          ],
          image: post?.integration?.picture || '',
          identifier: post?.integration?.providerIdentifier || '',
          id: post?.integration?.id || '',
          name: post?.integration?.name || '',
          time: date.hour() * 60 + date.minute(),
        };
      });
    // posting times are minutes of the UTC day, moved to the clock of the day
    // in view (on a DST change day, the ones before the change are an hour off)
    const offset = day.hour(12).utcOffset();
    return sortBy(
      Object.values(
        groupBy(
          [
            ...createdPosts,
            ...integrations.flatMap((p) =>
              p.time.flatMap((t) => ({
                integration: p,
                identifier: p?.identifier,
                name: p?.name,
                id: p?.id,
                image: p?.picture,
                time: (((t?.time + offset) % 1440) + 1440) % 1440,
              }))
            ),
          ],
          (p: any) => p.time
        )
      ),
      (p) => p[0].time
    );
  }, [integrations, posts, postDates, startDate]);

  // the now line goes right before the first upcoming slot, only on today
  const now = useNow();
  const nowIndex = useMemo(() => {
    if (!options.length || !newDayjs(startDate).isSame(now, 'day')) {
      return -1;
    }
    const upcoming = options.findIndex((option) =>
      slotDate(startDate, option[0].time).isAfter(now)
    );
    return upcoming === -1 ? options.length : upcoming;
  }, [options, startDate, now]);

  if (!options.length) {
    return loading ? (
      <div className="flex flex-1 flex-col gap-2 p-4" aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="h-16 rounded-lg bg-newColColor motion-safe:animate-pulse"
          />
        ))}
      </div>
    ) : (
      <p
        role="status"
        className="grid flex-1 place-items-center p-6 text-center text-sm text-newTableText"
      >
        {t('calendar_no_slots', 'No posts or default time slots for this day.')}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-[10px] flex-1 relative">
      <div className="absolute start-0 top-0 w-full h-full flex flex-col overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
        {options.map((option, index) => (
          <Fragment key={option[0].time}>
            {/* sits in the 20px gap under the previous slot */}
            {index === nowIndex && (
              <DayNowLine
                now={now}
                className={clsx(index > 0 && '-mt-[20px]')}
              />
            )}
            <div className="sticky top-0 z-[20] shrink-0 border-y border-newTableBorder bg-newTableHeader py-2 text-center text-xs font-semibold tabular-nums">
              {slotDate(startDate, option[0].time).format(
                isUSCitizen() ? 'hh:mm A' : 'LT'
              )}
            </div>
            <div
              key={option[0].time}
              className="min-h-[60px] shrink-0 rounded-[10px] flex justify-center items-center gap-[10px] mb-[20px]"
            >
              <DaySlotColumn option={option} startDate={startDate} />
            </div>
          </Fragment>
        ))}
        {nowIndex === options.length && (
          <DayNowLine now={now} className="-mt-[20px]" />
        )}
      </div>
    </div>
  );
};
export const WeekView = () => {
  const { startDate, currentHour } = useCalendar();
  const t = useT();

  // Use dayjs to get localized day names
  const localizedDays = useMemo(() => {
    const currentLanguage = i18next.resolvedLanguage || 'en';
    dayjs.locale(currentLanguage);

    const days = [];
    const weekStart = newDayjs(startDate);
    for (let i = 0; i < 7; i++) {
      const day = weekStart.add(i, 'day');
      days.push({
        name: day.format('dddd'),
        day: day.format('L'),
        date: day,
      });
    }
    return days;
  }, [i18next.resolvedLanguage, startDate]);

  const includesToday = localizedDays.some(({ date }) =>
    date.isSame(currentHour, 'day')
  );

  return (
    <div className="flex min-w-0 flex-col text-textColor flex-1">
      <div className="flex-1 relative">
        <div
          tabIndex={0}
          role="region"
          aria-label={t('week', 'Week')}
          className="grid [grid-template-columns:64px_repeat(7,_minmax(112px,_1fr))] gap-px bg-newTableBorder absolute h-full start-0 top-0 w-full overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor"
        >
          <div className="sticky start-0 top-0 z-[21] flex h-14 items-center justify-center bg-newTableHeader text-xs font-medium">
            {t('time', 'Time')}
          </div>
          {localizedDays.map((day) => (
            <div
              key={day.name}
              aria-current={
                day.date.isSame(currentHour, 'day') ? 'date' : undefined
              }
              className={clsx(
                'sticky top-0 z-[20] flex h-14 min-w-0 flex-col items-center justify-center px-2 text-center',
                day.date.isSame(currentHour, 'day')
                  ? 'bg-boxFocused'
                  : day.date.isoWeekday() >= 6
                  ? 'bg-newColColor'
                  : 'bg-newTableHeader'
              )}
            >
              <div className="w-full truncate text-xs font-medium text-newTableText">
                {day.name}
              </div>
              <div
                className={clsx(
                  'text-[14px] font-[600] flex items-center justify-center gap-[6px]',
                  day.date.isSame(currentHour, 'day') &&
                    'text-[var(--accent-foreground)]'
                )}
              >
                {day.date.isSame(currentHour, 'day') && (
                  <div className="w-[6px] h-[6px] bg-newTableTextFocused rounded-full" />
                )}
                {day.day}
              </div>
            </div>
          ))}
          {hours.map((hour) => (
            <Fragment key={hour}>
              <div className="sticky start-0 z-[17] flex items-center justify-center whitespace-nowrap bg-newTableHeader px-1 text-xs tabular-nums text-newTableText">
                {includesToday && hour === currentHour.hour() ? (
                  <WeekNowTime />
                ) : (
                  convertTimeFormatBasedOnLocality(hour)
                )}
              </div>
              {localizedDays.map((day) => (
                <Fragment
                  key={`${startDate}-${day.date.format('YYYY-MM-DD')}-${hour}`}
                >
                  <div className="relative">
                    <CalendarColumn
                      getDate={day.date.hour(hour).startOf('hour')}
                    />
                  </div>
                </Fragment>
              ))}
            </Fragment>
          ))}
          <WeekNowLine days={localizedDays.map((day) => day.date)} />
        </div>
      </div>
    </div>
  );
};
export const MonthView = () => {
  const { startDate } = useCalendar();
  const t = useT();

  // Use dayjs to get localized day names
  const localizedDays = useMemo(() => {
    const currentLanguage = i18next.resolvedLanguage || 'en';
    dayjs.locale(currentLanguage);

    const days = [];
    // Starting from Monday (1) to Sunday (7)
    for (let i = 1; i <= 7; i++) {
      days.push({
        name: newDayjs().day(i).format('dddd'),
        short: newDayjs().day(i).format('ddd'),
      });
    }
    return days;
  }, [i18next.resolvedLanguage]);

  const calendarDays = useMemo(() => {
    const monthStart = newDayjs(startDate);
    const currentMonth = monthStart.month();

    const startOfMonth = monthStart.startOf('month');

    // Calculate the day offset for Monday (isoWeekday() returns 1 for Monday)
    const startDayOfWeek = startOfMonth.isoWeekday(); // 1 for Monday, 7 for Sunday
    const daysBeforeMonth = startDayOfWeek - 1; // Days to show from the previous month

    // Get the start date (Monday of the first week that includes this month)
    const calendarStartDate = startOfMonth.subtract(daysBeforeMonth, 'day');

    // Create an array to hold the calendar days (6 weeks * 7 days = 42 days max)
    const calendarDays = [];
    let currentDay = calendarStartDate;
    for (let i = 0; i < 42; i++) {
      let label = 'current-month';
      if (currentDay.month() < currentMonth) label = 'previous-month';
      if (currentDay.month() > currentMonth) label = 'next-month';
      calendarDays.push({
        day: currentDay,
        label,
      });

      // Move to the next day
      currentDay = currentDay.add(1, 'day');
    }
    return calendarDays;
  }, [startDate]);

  return (
    <div className="flex min-w-0 flex-col text-textColor flex-1">
      <div className="flex-1 flex relative">
        {/* on phones the whole month fits the width, posts show as channel avatars */}
        <div className="grid grid-cols-7 grid-rows-[3rem_auto] mobile:grid-rows-[2rem_auto] gap-px bg-newTableBorder absolute start-0 top-0 overflow-auto w-full h-full scrollbar scrollbar-thumb-tableBorder scrollbar-track-secondary">
          {localizedDays.map((day, index) => (
            <div
              key={day.name}
              className={clsx(
                'z-[20] px-1 flex min-w-0 justify-center items-center sticky top-0 text-xs font-medium',
                index >= 5 ? 'bg-newColColor' : 'bg-newTableHeader'
              )}
            >
              <div className="min-w-0 truncate mobile:hidden">{day.name}</div>
              <div className="hidden mobile:block min-w-0 truncate">
                {day.short}
              </div>
            </div>
          ))}
          {calendarDays.map((date, index) => (
            <div key={index} className="flex min-w-0">
              <CalendarColumn
                getDate={newDayjs(date.day).endOf('day')}
                randomHour={true}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
export const ListView = () => {
  const t = useT();
  const user = useUser();
  const { loading, listPosts, listState } = useCalendar();
  const emptyMessage =
    listState === 'scheduled'
      ? t('no_upcoming_posts', 'No upcoming posts scheduled')
      : listState === 'draft'
      ? t('no_draft_posts', 'No draft posts')
      : listState === 'published'
      ? t('no_published_posts', 'No published posts')
      : t('no_posts', 'No posts');

  // Use shared post actions hook
  const {
    editPost,
    deletePost,
    copyDebugJson,
    openStatistics,
    openMissingRelease,
    openPost,
  } = usePostActions();

  // Group posts by date
  const groupedPosts = useMemo(() => {
    const groups: { [key: string]: any[] } = {};
    listPosts.forEach((post) => {
      const dateKey = fromUtc(post.publishDate).format('YYYY-MM-DD');
      if (!groups[dateKey]) {
        groups[dateKey] = [];
      }
      groups[dateKey].push(post);
    });
    return Object.entries(groups).sort(([a], [b]) => a.localeCompare(b));
  }, [listPosts]);

  if (loading) {
    return (
      <div role="status" className="flex flex-1 flex-col gap-2 p-4">
        <span className="sr-only">{t('loading', 'Loading...')}</span>
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-16 rounded-lg bg-newColColor motion-safe:animate-pulse"
          />
        ))}
      </div>
    );
  }

  if (listPosts.length === 0) {
    return (
      <div
        role="status"
        className="grid flex-1 place-items-center p-6 text-center text-sm font-medium text-newTableText"
      >
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-[10px] flex-1 relative">
      <div className="absolute start-0 top-0 w-full h-full flex flex-col overflow-auto scrollbar scrollbar-thumb-fifth scrollbar-track-newBgColor">
        {groupedPosts.map(([dateKey, datePosts]) => (
          <Fragment key={dateKey}>
            <div className="sticky top-0 z-[20] border-b border-newTableBorder bg-newTableHeader px-3 py-2 text-sm font-semibold">
              {newDayjs(dateKey).format(
                isUSCitizen() ? 'dddd, MMMM D, YYYY' : 'dddd, D MMMM YYYY'
              )}
            </div>
            <div className="flex flex-col gap-[10px] mb-[20px] px-[10px]">
              {datePosts.map((post) => (
                <CalendarItem
                  key={post.id}
                  display="day"
                  date={fromUtc(post.publishDate)}
                  state={post.state}
                  statistics={openStatistics(post.id)}
                  missingRelease={openMissingRelease(post.id)}
                  openPost={openPost(post)}
                  editPost={editPost(post, false)}
                  duplicatePost={editPost(post, true)}
                  copyDebugJson={
                    user?.isSuperAdmin ? copyDebugJson(post) : undefined
                  }
                  post={post}
                  deletePost={deletePost(post)}
                />
              ))}
            </div>
          </Fragment>
        ))}
      </div>
    </div>
  );
};

export const Calendar = () => {
  const {
    display,
    loading,
    loadError,
    reloadCalendarView,
    integrations,
    posts,
    listPosts,
  } = useCalendar();
  const t = useT();
  if (loadError) {
    return (
      <div
        role="alert"
        className="grid flex-1 place-content-center gap-2 p-6 text-center"
      >
        <p>{t('could_not_load_posts', 'Could not load your posts.')}</p>
        <button type="button" onClick={reloadCalendarView}>
          {t('try_again', 'Try again')}
        </button>
      </div>
    );
  }
  if (
    !integrations.length &&
    !(display === 'list' ? listPosts : posts).length
  ) {
    return (
      <div className="grid flex-1 place-items-center p-6 text-center">
        <div className="max-w-sm">
          <h2 className="text-lg font-semibold">
            {t('no_channels', 'No channels yet')}
          </h2>
          <p className="mt-1 text-sm text-newTableText">
            {t('connect_your_accounts', 'Connect your accounts')}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 rounded-xl border border-newTableBorder bg-newBgColorInner overflow-hidden"
      aria-busy={loading}
    >
      {loading && display !== 'list' && (
        <span role="status" className="sr-only">
          {t('loading', 'Loading...')}
        </span>
      )}
      {display === 'list' ? (
        <ListView />
      ) : display === 'day' ? (
        <DayView />
      ) : display === 'week' ? (
        <WeekView />
      ) : (
        <MonthView />
      )}
    </div>
  );
};
export const CalendarColumn: FC<{
  getDate: dayjs.Dayjs;
  randomHour?: boolean;
}> = memo((props) => {
  const t = useT();

  const { getDate, randomHour } = props;
  const user = useUser();
  const {
    integrations,
    posts,
    postDates,
    changeDate,
    display,
    reloadCalendarView,
    sets,
    signature,
    loading,
    currentHour,
  } = useCalendar();
  const modal = useModals();
  const fetch = useFetch();

  // Use shared post actions hook
  const {
    editPost,
    deletePost,
    copyDebugJson,
    openStatistics,
    openMissingRelease,
    openPost,
  } = usePostActions();
  const postList = useMemo(() => {
    if (display === 'week') {
      const start = getDate.startOf('hour').valueOf();
      const end = getDate.endOf('hour').valueOf();
      return posts.filter((post) => {
        const time = postDates.get(post).valueOf();
        return time >= start && time < end;
      });
    }
    const format = display === 'day' ? 'YYYY-MM-DD HH:mm' : 'DD/MM/YYYY';
    const cell = getDate.format(format);
    return posts.filter((post) => postDates.get(post).format(format) === cell);
  }, [posts, postDates, display, getDate]);
  const [showAll, setShowAll] = useState(false);
  const list = showAll ? postList : postList.slice(0, 3);

  // currentHour comes from one shared clock, so passed hours get blocked
  // while the calendar stays open
  const isBeforeNow = useMemo(
    () => getDate.startOf('hour').isBefore(currentHour),
    [getDate, currentHour]
  );

  const [{ canDrop }, drop] = useDrop(
    () => ({
      accept: 'post',
      drop: async (item: any) => {
        if (isBeforeNow) return;

        // Find the post to check its state
        const post = posts.find((p) => p.id === item.id);
        let action: 'schedule' | 'update' = 'schedule';

        // Check if post is already published or queued in the past
        if (
          post &&
          (post.state === 'PUBLISHED' ||
            (post.state === 'QUEUE' &&
              dayjs().isAfter(dayjs.utc(post.publishDate))))
        ) {
          const whatToDo = await new Promise<'schedule' | 'update' | 'cancel'>(
            (resolve) => {
              modal.openModal({
                title: t('what_do_you_want_to_do', 'What do you want to do?'),
                children: (
                  <div className="flex flex-col">
                    <div className="text-[20px] mb-[20px]">
                      {t(
                        'post_already_published_republish_warning',
                        'This post was already published. Republishing will publish it again to'
                      )}{' '}
                      {post.integration?.name} {t('republish_at', 'at')}{' '}
                      {getDate.format('DD/MM/YYYY HH:mm')}.
                      {(!!item.interval || !!post.intervalInDays) && (
                        <div className="mt-[10px]">
                          {t(
                            'republish_recurring_note',
                            'This is a recurring post: your changes apply to all future recurrences starting now.'
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex w-full gap-[10px]">
                      <div className="flex-1 flex">
                        <Button
                          type="button"
                          className="flex-1"
                          onClick={() => {
                            modal.closeAll();
                            resolve('update');
                          }}
                        >
                          {t(
                            'just_update_post_details',
                            'Just update the post details'
                          )}
                        </Button>
                      </div>
                      <div className="flex-1 flex">
                        <Button
                          type="button"
                          className="flex-1"
                          onClick={() => {
                            modal.closeAll();
                            resolve('schedule');
                          }}
                        >
                          {t('reschedule_post', 'Reschedule the post')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ),
                onClose: () => resolve('cancel'),
              });
            }
          );

          if (whatToDo === 'cancel') {
            return;
          }
          action = whatToDo;
        }

        if (!item.interval) {
          changeDate(item.id, getDate);
        }
        const { status } = await fetch(`/posts/${item.id}/date`, {
          method: 'PUT',
          body: JSON.stringify({
            date: getDate.utc().format('YYYY-MM-DDTHH:mm:ss'),
            action,
            // published posts always confirm via the modal before reaching here;
            // for QUEUE posts the flag is a no-op on the server
            ...(action === 'schedule' ? { republish: true } : {}),
          }),
        });
        if (status !== 500) {
          if (item.interval || action === 'schedule') {
            reloadCalendarView();
            return;
          }
          return;
        }
      },
      collect: (monitor) => ({
        canDrop: isBeforeNow
          ? false
          : !!monitor.canDrop() && !!monitor.isOver(),
      }),
    }),
    [posts, isBeforeNow]
  );

  const addModal = useCallback(async () => {
    const set: any = !sets.length
      ? undefined
      : await new Promise((resolve) => {
          modal.openModal({
            title: t('select_set', 'Select a Set'),
            closeOnClickOutside: true,
            askClose: false,
            closeOnEscape: true,
            withCloseButton: true,
            onClose: () => resolve('exit'),
            children: (
              <SetSelectionModal
                sets={sets}
                onSelect={(selectedSet) => {
                  resolve(selectedSet);
                  modal.closeAll();
                }}
                onContinueWithoutSet={() => {
                  resolve(undefined);
                  modal.closeAll();
                }}
              />
            ),
          });
        });

    if (set === 'exit') return;

    modal.openModal({
      id: 'add-edit-modal',
      closeOnClickOutside: false,
      removeLayout: true,
      closeOnEscape: false,
      withCloseButton: false,
      askClose: true,
      fullScreen: true,
      classNames: {
        modal: 'w-[100%] max-w-[1400px] text-textColor',
      },
      children: (
        <AddEditModal
          allIntegrations={integrations.map((p) => ({
            ...p,
          }))}
          integrations={integrations.slice(0).map((p) => ({
            ...p,
          }))}
          mutate={reloadCalendarView}
          {...(signature?.id && !set
            ? {
                onlyValues: [
                  {
                    content: '\n' + signature.content,
                  },
                ],
              }
            : {})}
          date={
            randomHour
              ? getDate.hour(Math.floor(Math.random() * 24))
              : getDate.format('YYYY-MM-DDTHH:mm:ss') ===
                newDayjs().startOf('hour').format('YYYY-MM-DDTHH:mm:ss')
              ? newDayjs().add(10, 'minute')
              : getDate
          }
          {...(set?.content ? { set: JSON.parse(set.content) } : {})}
          reopenModal={() => ({})}
        />
      ),
      size: '80%',
    });
  }, [integrations, getDate, sets, signature]);

  const addProvider = useAddProvider();
  const today = getDate.isSame(currentHour, 'day');
  const compact = display === 'month';
  const addLabel = integrations.length
    ? `${t('create_new_post', 'Create Post')} · ${getDate.format(
        compact ? 'LL' : 'LLL'
      )}`
    : t('add_channel', 'Add channel');
  return (
    <div
      className={clsx(
        'group/slot relative flex min-h-full w-full min-w-0 flex-col',
        display === 'day' && 'mx-2 rounded-lg border border-newTableBorder',
        today
          ? 'bg-boxFocused'
          : getDate.isoWeekday() >= 6
          ? 'bg-newBgColor'
          : 'bg-newBgColorInner',
        canDrop && 'ring-2 ring-inset ring-btnPrimary'
      )}
      ref={drop as any}
    >
      {compact && (
        <div className="flex justify-center py-1 text-xs tabular-nums">
          <span
            aria-current={today ? 'date' : undefined}
            className={clsx(
              'grid size-6 place-items-center rounded-full',
              today
                ? 'bg-customColor45 font-semibold text-white'
                : 'text-newTableText'
            )}
          >
            {getDate.date()}
          </span>
        </div>
      )}
      <div
        className={clsx(
          'flex min-w-0 flex-1 flex-col gap-1 p-1',
          compact ? 'min-h-16 mobile:p-0.5' : 'min-h-[64px]'
        )}
      >
        {loading && (
          <div
            aria-hidden="true"
            className="m-1 h-9 rounded-md bg-newColColor motion-safe:animate-pulse"
          />
        )}
        {list.map((post) => (
          <CalendarItem
            key={post.id}
            display={display as 'day' | 'week' | 'month'}
            date={getDate}
            state={post.state}
            statistics={openStatistics(post.id)}
            missingRelease={openMissingRelease(post.id)}
            openPost={openPost(post)}
            editPost={editPost(post, false)}
            duplicatePost={editPost(post, true)}
            copyDebugJson={user?.isSuperAdmin ? copyDebugJson(post) : undefined}
            post={post}
            deletePost={deletePost(post)}
          />
        ))}
        {postList.length > 3 && (
          <button
            type="button"
            aria-expanded={showAll}
            aria-label={
              showAll
                ? t('show_less', '- Show less')
                : `${t('show_more', '+ Show more')} (${postList.length - 3})`
            }
            onClick={() => setShowAll(!showAll)}
            className="min-h-6 min-w-0 cursor-pointer truncate rounded text-xs font-semibold text-[var(--accent-foreground)] transition-colors duration-150 hover:bg-boxHover focus-visible:bg-boxHover motion-reduce:transition-none"
          >
            <span className={clsx(compact && 'mobile:hidden')}>
              {showAll
                ? t('show_less', '- Show less')
                : `${t('show_more', '+ Show more')} (${postList.length - 3})`}
            </span>
            {compact && (
              <span className="hidden mobile:inline" aria-hidden="true">
                {showAll ? '−' : `+${postList.length - 3}`}
              </span>
            )}
          </button>
        )}
        {!isBeforeNow && !loading && (
          <button
            type="button"
            aria-label={addLabel}
            title={addLabel}
            onClick={integrations.length ? addModal : addProvider}
            className={clsx(
              'relative z-[16] flex min-h-7 min-w-0 flex-1 cursor-pointer flex-wrap items-center justify-center gap-2 rounded-md text-[var(--accent-foreground)] transition-colors duration-150 hover:bg-boxFocused focus-visible:bg-boxFocused active:bg-newColColor motion-reduce:transition-none',
              display === 'day' && 'py-2'
            )}
          >
            <span
              aria-hidden="true"
              className={clsx(
                'grid size-6 shrink-0 place-items-center rounded-md bg-boxFocused text-lg leading-none transition-opacity duration-150 motion-reduce:transition-none',
                display !== 'day' &&
                  '[@media(hover:hover)]:opacity-0 group-hover/slot:opacity-100 group-focus-within/slot:opacity-100'
              )}
            >
              +
            </span>
            {display === 'day' &&
              integrations.map((integration, index) => (
                <span
                  key={`${integration.id}-${index}`}
                  className="relative size-7 shrink-0"
                  title={integration.name}
                >
                  <SafeImage
                    src={integration.picture || '/no-picture.jpg'}
                    className="rounded-md"
                    alt={integration.name}
                    width={28}
                    height={28}
                  />
                  <img
                    src={`/icons/platforms/${integration.identifier}.${
                      integration.identifier === 'youtube' ? 'svg' : 'png'
                    }`}
                    className="absolute -bottom-0.5 -end-0.5 size-3.5 rounded border border-newTableBorder bg-newBgColorInner"
                    alt=""
                  />
                </span>
              ))}
          </button>
        )}
      </div>
    </div>
  );
});

const statusStyles: Record<State, string> = {
  DRAFT: 'bg-newColColor text-newTableText',
  QUEUE: 'bg-sky-50 text-sky-900',
  PUBLISHED: 'bg-emerald-50 text-emerald-900',
  ERROR: 'bg-red-50 text-red-900',
};
const statusSymbols: Record<State, string> = {
  DRAFT: '–',
  QUEUE: '◷',
  PUBLISHED: '✓',
  ERROR: '!',
};

const CalendarItem: FC<{
  date: dayjs.Dayjs;
  editPost: () => void;
  duplicatePost: () => void;
  copyDebugJson?: () => void;
  deletePost: () => void;
  statistics: () => void;
  missingRelease?: () => void;
  openPost: () => void;
  state: State;
  display: 'day' | 'week' | 'month';
  post: Post & {
    integration: Integration;
    tags: {
      tag: Tags;
    }[];
  };
}> = memo((props) => {
  const t = useT();
  const {
    editPost,
    statistics,
    duplicatePost,
    copyDebugJson,
    post,
    date,
    state,
    display,
    deletePost,
    missingRelease,
    openPost,
  } = props;
  const { disableXAnalytics } = useVariables();
  const user = useUser();
  const showCreationMethodBadge =
    user?.impersonate &&
    post.creationMethod &&
    post.creationMethod !== 'UNKNOWN';
  const preview = useCallback(() => {
    window.open(`/p/` + post.id + '?share=true', '_blank');
  }, [post]);
  const [{ opacity }, dragRef] = useDrag(
    () => ({
      type: 'post',
      item: {
        id: post.id,
        interval: !!post.intervalInDays,
        date,
      },
      collect: (monitor) => ({
        opacity: monitor.isDragging() ? 0 : 1,
      }),
    }),
    [post.id, post.intervalInDays, date]
  );
  const status = usePostStatusLabels()[state];
  const compact = display === 'month';
  const scheduled = fromUtc(post.publishDate);
  const previewText =
    stripHtmlValidation('none', post.content || '', false, true, false) ||
    t('no_content', 'No content');
  const tags = post.tags.map(({ tag }) => tag.name).join(', ');
  const tagColor = post.tags[0]?.tag.color;
  const canOpenPost =
    (state === 'PUBLISHED' || state === 'ERROR') &&
    !post.intervalInDays &&
    post.releaseURL?.startsWith('http');
  const canShowStatistics =
    Boolean(post.releaseId) &&
    !(post.integration.providerIdentifier === 'x' && disableXAnalytics);
  const statisticsAction =
    post.releaseId === 'missing' ? missingRelease : statistics;
  const error =
    state === 'ERROR'
      ? post.error ||
        t(
          'calendar_publish_failed',
          'An error occurred while publishing this post'
        )
      : undefined;

  return (
    <article
      ref={dragRef as any}
      style={{ opacity }}
      className="relative flex w-full min-w-0 flex-col rounded-lg border border-newTableBorder bg-newBgColorInner transition-[border-color,box-shadow] duration-150 hover:border-btnPrimary hover:shadow-sm focus-within:border-btnPrimary motion-reduce:transition-none"
    >
      <div
        className={clsx(
          'flex min-w-0 items-start',
          compact && 'mobile:flex-col mobile:items-stretch'
        )}
      >
        <button
          type="button"
          onClick={editPost}
          className={clsx(
            'min-h-8 min-w-0 flex-1 cursor-pointer rounded-md p-1.5 text-start focus-visible:!outline-offset-[-2px]',
            compact && 'mobile:p-0.5'
          )}
        >
          <span
            className={clsx(
              'flex min-w-0 flex-wrap items-center gap-1.5',
              compact &&
                'mobile:flex-nowrap mobile:justify-center mobile:gap-0.5'
            )}
          >
            <span className="relative size-5 shrink-0">
              <img
                className="size-5 rounded-md"
                src={post.integration.picture || '/no-picture.jpg'}
                alt={post.integration.name}
              />
              <img
                className="absolute -bottom-0.5 -end-0.5 size-3 rounded border border-newTableBorder bg-newBgColorInner"
                src={`/icons/platforms/${post.integration.providerIdentifier}.${
                  post.integration.providerIdentifier === 'youtube'
                    ? 'svg'
                    : 'png'
                }`}
                alt=""
              />
            </span>
            <time
              dateTime={scheduled.format()}
              className={clsx(
                'min-w-0 truncate text-xs font-medium tabular-nums text-newTableText',
                compact && 'mobile:sr-only'
              )}
            >
              {scheduled.format(isUSCitizen() ? 'h:mm A' : 'HH:mm')}
            </time>
            {compact && (
              <span
                aria-hidden="true"
                title={error || status}
                className={clsx(
                  'hidden rounded px-0.5 text-[10px] font-semibold mobile:inline',
                  statusStyles[state]
                )}
              >
                {statusSymbols[state]}
              </span>
            )}
          </span>
          <span
            className={clsx(
              'mt-1 line-clamp-2 break-words text-xs leading-4 text-btnText',
              compact && 'mobile:sr-only'
            )}
            title={previewText}
          >
            {previewText}
          </span>
          <span
            title={error || status}
            className={clsx(
              'mt-1 inline-block max-w-full truncate rounded px-1.5 align-top text-[11px] font-semibold leading-5',
              statusStyles[state],
              compact && 'mobile:sr-only'
            )}
          >
            {status}
          </span>
          {error && <span className="sr-only">{error}</span>}
          {tags && (
            <span
              title={tags}
              className={clsx(
                'mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-newTableText',
                compact && 'mobile:sr-only'
              )}
            >
              {tagColor && (
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: tagColor }}
                />
              )}
              <span className="truncate">{tags}</span>
            </span>
          )}
        </button>
        <Menu
          withinPortal
          position="bottom-end"
          shadow="sm"
          zIndex={510}
          transitionDuration={0}
          classNames={{
            dropdown: 'bg-newBgColorInner border-newTableBorder',
            item: 'text-btnText hover:bg-boxHover',
          }}
        >
          <Menu.Target>
            <button
              type="button"
              aria-label={t('calendar_post_actions', 'Post actions')}
              className={clsx(
                'grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-sm font-bold text-newTableText transition-colors duration-150 hover:bg-boxHover active:bg-newColColor motion-reduce:transition-none',
                compact && 'mobile:w-full'
              )}
            >
              <span aria-hidden="true">⋯</span>
            </button>
          </Menu.Target>
          <Menu.Dropdown>
            {error && (
              <Menu.Label className="max-w-56 whitespace-normal break-words text-red-900">
                {error}
              </Menu.Label>
            )}
            {canOpenPost && (
              <Menu.Item onClick={openPost}>
                {t('open_post', 'Open Post')}
              </Menu.Item>
            )}
            {canShowStatistics && statisticsAction && (
              <Menu.Item onClick={statisticsAction}>
                {t('post_statistics', 'Post Statistics')}
              </Menu.Item>
            )}
            <Menu.Item onClick={preview}>
              {t('preview_post', 'Preview Post')}
            </Menu.Item>
            <Menu.Item onClick={duplicatePost}>
              {t('duplicate_post', 'Duplicate Post')}
            </Menu.Item>
            {copyDebugJson && (
              <Menu.Item onClick={copyDebugJson}>
                {t('copy_debug_json', 'Copy Debug JSON')}
              </Menu.Item>
            )}
            <Menu.Item onClick={deletePost} color="red">
              {t('delete_post', 'Delete Post')}
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
      {showCreationMethodBadge && (
        <div className="absolute -bottom-1 -end-1 z-10">
          <CreationMethodBadge
            creationMethod={post.creationMethod}
            ringColor="var(--new-bgColor)"
          />
        </div>
      )}
    </article>
  );
});
const DebugJsonModal: FC<{ post: any }> = ({ post }) => {
  const t = useT();
  const fetch = useFetch();
  const toaster = useToaster();
  const { closeCurrent } = useModals();

  const copyPostId = useCallback(() => {
    copy(post.id);
    toaster.show(
      t('post_id_copied', 'Post ID copied to clipboard'),
      'success'
    );
    closeCurrent();
  }, [post, toaster, t, closeCurrent]);

  const copyJson = useCallback(async () => {
    try {
      const data = await (
        await fetch(`/posts/group/${post.group}/debug-export`)
      ).json();
      copy(JSON.stringify(data, null, 2));
      toaster.show(
        t('debug_json_copied', 'Debug JSON copied to clipboard'),
        'success'
      );
      closeCurrent();
    } catch {
      toaster.show(
        t('debug_json_copy_failed', 'Failed to copy debug data'),
        'warning'
      );
    }
  }, [fetch, post, toaster, t, closeCurrent]);

  return (
    <div className="flex flex-col gap-[16px] p-[16px]">
      <div className="text-textColor text-[14px]">
        {t('debug_choose_copy', 'Choose what you want to copy')}
      </div>
      <div className="flex gap-[10px]">
        <Button onClick={copyPostId}>
          {t('copy_post_id', 'Copy post id')}
        </Button>
        <Button secondary onClick={copyJson}>
          {t('copy_debug_json', 'Copy Debug JSON')}
        </Button>
      </div>
    </div>
  );
};
const CopyDebug = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('copy_debug_json', 'Copy Debug JSON')}
    >
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
};
const Duplicate = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 32 32"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('duplicate_post', 'Duplicate Post')}
    >
      <path
        d="M27 5H9C8.46957 5 7.96086 5.21071 7.58579 5.58579C7.21071 5.96086 7 6.46957 7 7V9H5C4.46957 9 3.96086 9.21071 3.58579 9.58579C3.21071 9.96086 3 10.4696 3 11V25C3 25.5304 3.21071 26.0391 3.58579 26.4142C3.96086 26.7893 4.46957 27 5 27H23C23.5304 27 24.0391 26.7893 24.4142 26.4142C24.7893 26.0391 25 25.5304 25 25V23H27C27.5304 23 28.0391 22.7893 28.4142 22.4142C28.7893 22.0391 29 21.5304 29 21V7C29 6.46957 28.7893 5.96086 28.4142 5.58579C28.0391 5.21071 27.5304 5 27 5ZM23 11V13H5V11H23ZM23 25H5V15H23V25ZM27 21H25V11C25 10.4696 24.7893 9.96086 24.4142 9.58579C24.0391 9.21071 23.5304 9 23 9H9V7H27V21Z"
        fill="currentColor"
      />
    </svg>
  );
};
const Preview = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 32 32"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('preview_post', 'Preview Post')}
    >
      <path
        d="M30.9137 15.595C30.87 15.4963 29.8112 13.1475 27.4575 10.7937C24.3212 7.6575 20.36 6 16 6C11.64 6 7.67874 7.6575 4.54249 10.7937C2.18874 13.1475 1.12499 15.5 1.08624 15.595C1.02938 15.7229 1 15.8613 1 16.0012C1 16.1412 1.02938 16.2796 1.08624 16.4075C1.12999 16.5062 2.18874 18.8538 4.54249 21.2075C7.67874 24.3425 11.64 26 16 26C20.36 26 24.3212 24.3425 27.4575 21.2075C29.8112 18.8538 30.87 16.5062 30.9137 16.4075C30.9706 16.2796 31 16.1412 31 16.0012C31 15.8613 30.9706 15.7229 30.9137 15.595ZM16 24C12.1525 24 8.79124 22.6012 6.00874 19.8438C4.86704 18.7084 3.89572 17.4137 3.12499 16C3.89551 14.5862 4.86686 13.2915 6.00874 12.1562C8.79124 9.39875 12.1525 8 16 8C19.8475 8 23.2087 9.39875 25.9912 12.1562C27.1352 13.2912 28.1086 14.5859 28.8812 16C27.98 17.6825 24.0537 24 16 24ZM16 10C14.8133 10 13.6533 10.3519 12.6666 11.0112C11.6799 11.6705 10.9108 12.6075 10.4567 13.7039C10.0026 14.8003 9.88377 16.0067 10.1153 17.1705C10.3468 18.3344 10.9182 19.4035 11.7573 20.2426C12.5965 21.0818 13.6656 21.6532 14.8294 21.8847C15.9933 22.1162 17.1997 21.9974 18.2961 21.5433C19.3924 21.0892 20.3295 20.3201 20.9888 19.3334C21.6481 18.3467 22 17.1867 22 16C21.9983 14.4092 21.3657 12.884 20.2408 11.7592C19.1159 10.6343 17.5908 10.0017 16 10ZM16 20C15.2089 20 14.4355 19.7654 13.7777 19.3259C13.1199 18.8864 12.6072 18.2616 12.3045 17.5307C12.0017 16.7998 11.9225 15.9956 12.0768 15.2196C12.2312 14.4437 12.6122 13.731 13.1716 13.1716C13.731 12.6122 14.4437 12.2312 15.2196 12.0769C15.9956 11.9225 16.7998 12.0017 17.5307 12.3045C18.2616 12.6072 18.8863 13.1199 19.3259 13.7777C19.7654 14.4355 20 15.2089 20 16C20 17.0609 19.5786 18.0783 18.8284 18.8284C18.0783 19.5786 17.0609 20 16 20Z"
        fill="currentColor"
      />
    </svg>
  );
};
const OpenPost = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('open_post', 'Open Post')}
    >
      <path
        d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2Zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8ZM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96ZM4.26 14C4.1 13.36 4 12.69 4 12s.1-1.36.26-2h3.38c-.08.66-.14 1.32-.14 2s.06 1.34.14 2H4.26Zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A7.99 7.99 0 0 1 5.08 16Zm2.95-8H5.08a7.99 7.99 0 0 1 4.33-3.56A15.65 15.65 0 0 0 8.03 8ZM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96ZM14.34 14H9.66c-.09-.66-.16-1.32-.16-2s.07-1.35.16-2h4.68c.09.65.16 1.32.16 2s-.07 1.34-.16 2Zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8.03 8.03 0 0 1-4.33 3.56ZM16.36 14c.08-.66.14-1.32.14-2s-.06-1.34-.14-2h3.38c.16.64.26 1.31.26 2s-.1 1.36-.26 2h-3.38Z"
        fill="currentColor"
      />
    </svg>
  );
};
export const Statistics = () => {
  const t = useT();
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 32 32"
      fill="none"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('post_statistics', 'Post Statistics')}
    >
      <path
        d="M28 25H27V5C27 4.73478 26.8946 4.48043 26.7071 4.29289C26.5196 4.10536 26.2652 4 26 4H19C18.7348 4 18.4804 4.10536 18.2929 4.29289C18.1054 4.48043 18 4.73478 18 5V10H12C11.7348 10 11.4804 10.1054 11.2929 10.2929C11.1054 10.4804 11 10.7348 11 11V16H6C5.73478 16 5.48043 16.1054 5.29289 16.2929C5.10536 16.4804 5 16.7348 5 17V25H4C3.73478 25 3.48043 25.1054 3.29289 25.2929C3.10536 25.4804 3 25.7348 3 26C3 26.2652 3.10536 26.5196 3.29289 26.7071C3.48043 26.8946 3.73478 27 4 27H28C28.2652 27 28.5196 26.8946 28.7071 26.7071C28.8946 26.5196 29 26.2652 29 26C29 25.7348 28.8946 25.4804 28.7071 25.2929C28.5196 25.1054 28.2652 25 28 25ZM20 6H25V25H20V6ZM13 12H18V25H13V12ZM7 18H11V25H7V18Z"
        fill="currentColor"
      />
    </svg>
  );
};

export const DeletePost = () => {
  const t = useT();
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      data-tooltip-id="tooltip"
      data-tooltip-content={t('delete_post', 'Delete Post')}
    >
      <path
        d="M15 10V18H9V10H15ZM14 4H9.9L8.9 5H6V7H18V5H15L14 4ZM17 8H7V18C7 19.1 7.9 20 9 20H15C16.1 20 17 19.1 17 18V8Z"
        fill="currentColor"
      />
    </svg>
  );
};

export const SetSelectionModal: FC<{
  sets: any[];
  onSelect: (set: any) => void;
  onContinueWithoutSet: () => void;
}> = ({ sets, onSelect, onContinueWithoutSet }) => {
  const t = useT();

  return (
    <div className="flex flex-col gap-4">
      <div className="text-lg font-medium">
        {t('choose_set_or_continue', 'Choose a set or continue without one')}
      </div>

      <div className="flex flex-col gap-2 max-h-60 overflow-y-auto">
        {sets.map((set) => (
          <div
            key={set.id}
            onClick={() => onSelect(set)}
            className="p-3 border border-tableBorder rounded-lg cursor-pointer hover:transition-colors"
          >
            <div className="font-medium">{set.name}</div>
            {set.description && (
              <div className="text-sm text-gray-400 mt-1">
                {set.description}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="flex gap-2 pt-2 border-t border-tableBorder">
        <button
          onClick={onContinueWithoutSet}
          className="flex-1 px-4 py-2 text-textColor rounded-lg hover:transition-colors"
        >
          {t('continue_without_set', 'Continue without set')}
        </button>
      </div>
    </div>
  );
};

'use client';

import { uniqBy } from 'lodash';
import React, { FC, useCallback, useMemo, useRef, useState } from 'react';
import { Integrations } from '@gitroom/frontend/components/launches/calendar.context';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import clsx from 'clsx';
import { useClickOutside } from '@mantine/hooks';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { useLaunchStore } from '@gitroom/frontend/components/new-launch/store';
import { useShallow } from 'zustand/react/shallow';
import {
  UserIcon,
  DropdownArrowIcon,
} from '@gitroom/frontend/components/ui/icons';

export const SelectCustomer: FC<{
  onChange: (value: string) => void;
  integrations: Integrations[];
  customer?: string;
  list?: boolean;
}> = (props) => {
  const { onChange, integrations, customer: currentCustomer, list } = props;
  const { setCurrent } = useLaunchStore(
    useShallow((state) => ({
      setCurrent: state.setCurrent,
    }))
  );
  const toaster = useToaster();
  const t = useT();
  const [customer, setCustomer] = useState(currentCustomer || '');
  const [pos, setPos] = useState<any>({});
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const ref = useClickOutside(() => {
    if (open) {
      setOpen(false);
    }
  });

  const openClose = useCallback(() => {
    if (open) {
      setOpen(false);
      return;
    }

    const { x, y, height } = ref.current?.getBoundingClientRect();
    setPos({ top: y + height, left: Math.min(x, window.innerWidth - 266) });
    setOpen(true);
  }, [open]);

  const totalCustomers = useMemo(() => {
    return uniqBy(integrations, (i) => i?.customer?.id).length;
  }, [integrations]);

  const selectCustomer = useCallback(
    (id: string) => () => {
      toaster.show(
        t('customer_socials_selected', 'Customer socials selected'),
        'success'
      );
      setCustomer(id);
      onChange(id);
      setOpen(false);
      setCurrent('global');
    },
    [onChange]
  );

  if (totalCustomers <= 1) {
    return null;
  }

  const customers = uniqBy(integrations, (u) => u?.customer?.name).filter(
    (f) => f.customer?.name
  );

  if (list) {
    return (
      <div className="flex flex-col gap-[8px] pb-[16px]">
        <div className="text-[14px] font-[600] text-textItemBlur">
          {t('customers', 'Customers')}
        </div>
        {customers.map((p) => {
          const selected = customer === p.customer?.id;
          return (
            <button
              type="button"
              aria-pressed={selected}
              onClick={selectCustomer(p.customer?.id)}
              key={p.customer?.id}
              className="flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-lg px-2 text-start transition-colors duration-150 hover:bg-boxHover motion-reduce:transition-none"
            >
              <div className="text-[14px] font-[600] truncate">
                {p.customer?.name}
              </div>
              <div
                className={clsx(
                  'w-[24px] h-[24px] min-w-[24px] rounded-full border-[1.5px] flex justify-center items-center',
                  selected ? 'border-btnPrimary' : 'border-newTextColor/20'
                )}
              >
                {selected && (
                  <div className="w-[12px] h-[12px] rounded-full bg-customColor45" />
                )}
              </div>
            </button>
          );
        })}
      </div>
    );
  }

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
        aria-label={t('select_customer_tooltip', 'Select Customer')}
        aria-expanded={open}
        data-tooltip-id="tooltip"
        data-tooltip-content={t('select_customer_tooltip', 'Select Customer')}
        onClick={openClose}
        className={clsx(
          'flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 transition-colors duration-150 hover:bg-boxHover motion-reduce:transition-none',
          open || customer
            ? 'border-btnPrimary bg-boxFocused text-[var(--accent-foreground)]'
            : 'border-newTableBorder'
        )}
      >
        <div>
          <UserIcon />
        </div>
        <div>
          <DropdownArrowIcon rotated={open} />
        </div>
      </button>
      {open && (
        <div
          style={pos}
          className="fixed flex max-h-80 w-[min(250px,calc(100vw-1rem))] flex-col overflow-y-auto rounded-lg border border-newTableBorder bg-newBgColorInner p-2 shadow-sm"
        >
          <div className="text-[14px] font-[600] px-[12px] mb-[5px]">
            {t('customers', 'Customers')}
          </div>
          {customers.map((p) => (
            <button
              type="button"
              aria-pressed={customer === p.customer?.id}
              onClick={selectCustomer(p.customer?.id)}
              key={p.customer?.id}
              className="min-h-8 cursor-pointer truncate rounded-md px-2 text-start text-sm font-medium transition-colors duration-150 hover:bg-boxHover motion-reduce:transition-none"
            >
              {p.customer?.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

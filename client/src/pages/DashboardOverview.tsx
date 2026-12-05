import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, CalendarDays, CheckCircle2, Clock3, ExternalLink, Plus, Users, WalletCards } from 'lucide-react';
import { format, isValid, parseISO } from 'date-fns';
import { dashboardApi } from '../lib/api';
import { queryKeys } from '../lib/queryClient';
import { getStorefrontUrl } from '../lib/subdomain';
import { useAuth } from '../contexts/AuthContext';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/EmptyState';
import type { Booking } from '../types';

const money = (amount: number) => new Intl.NumberFormat('en-NG', {
  style: 'currency', currency: 'NGN', maximumFractionDigits: 0,
}).format(Number.isFinite(amount) ? amount : 0);

const bookingDate = (value: string) => {
  const parsed = parseISO(value);
  return isValid(parsed) ? format(parsed, 'EEE, d MMM yyyy') : 'Date unavailable';
};

const serviceName = (booking: Booking) =>
  typeof booking.service === 'object' && booking.service ? booking.service.name : 'Service';

const statusStyle: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800',
  confirmed: 'bg-emerald-100 text-emerald-800',
  completed: 'bg-[#161817]/5 text-[#161817]/65',
  cancelled: 'bg-rose-100 text-rose-700',
  rejected: 'bg-rose-100 text-rose-700',
};

export const DashboardOverview: React.FC = () => {
  const { user } = useAuth();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: queryKeys.merchant.dashboard,
    queryFn: dashboardApi.getSummary,
  });

  if (isError) {
    return (
      <div className="min-h-full bg-[#F7F6F0] p-4 md:p-8">
        <div className="mx-auto max-w-6xl">
          <EmptyState
            type="error"
            title="Your dashboard could not load"
            description="We couldn’t reach your booking data. Check your connection and try again."
            primaryAction={{ label: 'Try again', onClick: () => { void refetch(); } }}
          />
        </div>
      </div>
    );
  }

  const metrics = data?.metrics;
  const recentBookings = data?.recentBookings ?? [];
  const upcoming = data?.upcomingAppointments ?? [];
  const storefrontUrl = getStorefrontUrl(user?.slug);
  const stats = [
    { label: 'Total bookings', value: metrics?.totalBookings ?? 0, icon: CalendarDays },
    { label: 'Pending requests', value: metrics?.pendingBookings ?? 0, icon: Clock3 },
    { label: 'Customers', value: metrics?.totalCustomers ?? 0, icon: Users },
    { label: 'Booking revenue', value: money(metrics?.totalRevenue ?? 0), icon: WalletCards },
  ];

  return (
    <main className="min-h-full bg-[#F7F6F0] p-4 md:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#161817]/45">Your workspace</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#161817] md:text-3xl">
              Welcome{user?.name ? `, ${user.name.split(' ')[0]}` : ''}
            </h1>
            <p className="mt-1 text-sm text-[#161817]/55">A clear view of your bookings and business today.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" className="h-10 rounded-xl border-[#161817]/15 bg-white text-[#161817] hover:bg-[#161817]/5">
              <a href={storefrontUrl} target="_blank" rel="noreferrer"><ExternalLink className="mr-2 h-4 w-4" />View booking page</a>
            </Button>
            <Button asChild className="h-10 rounded-xl bg-[#161817] text-white hover:bg-[#272b28]">
              <Link to="/dashboard/services"><Plus className="mr-2 h-4 w-4" />Add a service</Link>
            </Button>
          </div>
        </header>

        <section aria-label="Booking summary" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {stats.map(({ label, value, icon: Icon }) => (
            <div key={label} className="rounded-2xl border border-[#161817]/10 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-sm text-[#161817]/55">{label}</span>
                <span className="rounded-xl bg-[#C5F36A]/35 p-2 text-[#161817]"><Icon className="h-4 w-4" /></span>
              </div>
              <div className="mt-4 text-2xl font-semibold tracking-tight text-[#161817]">
                {isLoading ? <span className="inline-block h-7 w-24 animate-pulse rounded bg-[#161817]/10" /> : value}
              </div>
            </div>
          ))}
        </section>

        <section className="grid gap-5 lg:grid-cols-[1.25fr_0.75fr]">
          <div className="overflow-hidden rounded-2xl border border-[#161817]/10 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-[#161817]/8 px-5 py-4">
              <div>
                <h2 className="font-semibold text-[#161817]">Recent bookings</h2>
                <p className="mt-0.5 text-xs text-[#161817]/50">The latest activity from your customers</p>
              </div>
              <Link to="/dashboard/bookings" className="inline-flex items-center gap-1 text-sm font-medium text-[#161817] hover:underline">
                All bookings <ArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
            {isLoading ? (
              <div className="space-y-3 p-5">{[0, 1, 2].map((item) => <div key={item} className="h-14 animate-pulse rounded-xl bg-[#161817]/5" />)}</div>
            ) : recentBookings.length ? (
              <div className="divide-y divide-[#161817]/8">
                {recentBookings.slice(0, 6).map((booking) => (
                  <div key={booking._id} className="flex items-center justify-between gap-4 px-5 py-4">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#161817]">{booking.customer?.name || 'Customer'}</p>
                      <p className="mt-1 truncate text-xs text-[#161817]/50">{serviceName(booking)} · {bookingDate(booking.date)}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span className="text-sm font-semibold text-[#161817]">{money(booking.pricing?.totalAmount ?? 0)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${statusStyle[booking.status] || 'bg-[#161817]/5 text-[#161817]/65'}`}>{booking.status}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-5 py-12 text-center">
                <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#C5F36A]/35 text-[#161817]"><CalendarDays className="h-5 w-5" /></span>
                <p className="mt-3 text-sm font-medium text-[#161817]">Your first booking will show here</p>
                <p className="mt-1 text-xs text-[#161817]/50">Share your booking page so customers can book a service.</p>
                <Button asChild variant="outline" className="mt-4 rounded-xl border-[#161817]/15">
                  <a href={storefrontUrl} target="_blank" rel="noreferrer">Open booking page</a>
                </Button>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-[#161817]/10 bg-white shadow-sm">
            <div className="border-b border-[#161817]/8 px-5 py-4">
              <h2 className="font-semibold text-[#161817]">Upcoming appointments</h2>
              <p className="mt-0.5 text-xs text-[#161817]/50">Your next customer visits</p>
            </div>
            {isLoading ? (
              <div className="space-y-3 p-5">{[0, 1, 2].map((item) => <div key={item} className="h-14 animate-pulse rounded-xl bg-[#161817]/5" />)}</div>
            ) : upcoming.length ? (
              <div className="divide-y divide-[#161817]/8">
                {upcoming.slice(0, 5).map((booking: Booking) => (
                  <div key={booking._id} className="flex items-start gap-3 px-5 py-4">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#C5F36A]/35 text-[#161817]"><CheckCircle2 className="h-4 w-4" /></span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#161817]">{booking.customer?.name || 'Customer'}</p>
                      <p className="mt-1 text-xs text-[#161817]/50">{bookingDate(booking.date)} · {booking.timeSlot?.startTime || 'Time pending'}</p>
                      <p className="mt-1 truncate text-xs text-[#161817]/65">{serviceName(booking)}</p>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="px-5 py-10 text-center text-sm text-[#161817]/50">No upcoming appointments yet.</p>
            )}
            <div className="border-t border-[#161817]/8 p-4">
              <Link to="/dashboard/calendar" className="flex items-center justify-between rounded-xl bg-[#F7F6F0] px-4 py-3 text-sm font-medium text-[#161817] hover:bg-[#C5F36A]/25">
                Open calendar <ArrowUpRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
};

/**
 * Loads the signed-in merchant's live data before the workspace renders.
 *
 * The workspace screens were built against localStorage demo data. This module
 * fetches the same fields from the API and writes them into that storage shape
 * first, so every screen renders from the account rather than the sample
 * storefront. Demo-only surfaces (inbox, agent, connected apps) keep their
 * local state.
 */
(function () {
  'use strict';

  var A = window.VelaAuth;
  var STORAGE_KEY = 'vela.preview.workspace.v1';

  function naira(kobo) {
    return Math.round(Number(kobo || 0) / 100);
  }

  function formatSlot(iso) {
    var date = new Date(iso);
    var now = new Date();
    var day = date.toDateString() === now.toDateString()
      ? 'Today'
      : date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    var time = date.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit' });
    return day + ' at ' + time;
  }

  function formatPublished(iso) {
    if (!iso) return 'Not published yet';
    return new Date(iso).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function bookingStatus(booking) {
    var labels = {
      confirmed: booking.source === 'walk_in' ? 'Walk-in Confirmed' : 'Confirmed',
      completed: 'Completed',
      cancelled: 'Cancelled',
      no_show: 'No show'
    };
    return labels[booking.status] || 'Confirmed';
  }

  function invoiceStatus(status) {
    return { open: 'Open', paid: 'Paid', void: 'Void' }[status] || 'Open';
  }

  function relativeTime(iso) {
    var date = new Date(iso);
    var seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
    if (seconds < 60) return 'Just now';
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
    if (seconds < 7 * 86400) return Math.floor(seconds / 86400) + 'd ago';
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  function storeTrade(trade) {
    if (trade === 'photography' || trade === 'videography') return 'photographer';
    return trade || 'barber';
  }

  function readStored() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    } catch (error) {
      return {};
    }
  }

  async function fetchLive() {
    var now = Date.now();
    var from = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
    var to = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();
    var results = await Promise.all([
      A.request('/api/merchant'),
      A.request('/api/services?includeArchived=true'),
      A.request('/api/bookings?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to)),
      A.request('/api/staff'),
      A.request('/api/invoices?limit=100'),
      A.request('/api/conversations?limit=100'),
      A.request('/api/portfolio'),
      A.request('/api/payments?limit=50'),
      A.request('/api/availability/rules'),
      A.request('/api/auth/me'),
      A.request('/api/notifications?limit=20')
    ]);
    return {
      merchant: results[0].merchant,
      services: results[1].services || [],
      bookings: results[2].bookings || [],
      staff: results[3].staff || [],
      invoices: results[4].invoices || [],
      conversations: results[5].conversations || [],
      portfolio: results[6].items || [],
      payments: results[7].payments || [],
      availability: results[8],
      currentUser: results[9].user,
      notifications: (results[10].notifications || []).map(function (notification) {
        return {
          id: notification.id,
          type: notification.type,
          title: notification.title,
          body: notification.body || '',
          href: notification.href || '',
          read: Boolean(notification.read),
          createdAt: notification.createdAt,
          time: relativeTime(notification.createdAt)
        };
      })
    };
  }

  function toWorkspace(data) {
    var merchant = data.merchant;
    var staffById = {};
    data.staff.forEach(function (member) {
      staffById[member.id] = member;
    });

    var servicesById = {};
    var servicesList = data.services.map(function (service) {
      servicesById[service.id] = service;
      var assigned = service.staffId ? staffById[service.staffId] : null;
      return {
        id: service.id,
        name: service.name,
        duration: service.durationMinutes,
        buffer: service.bufferMinutes,
        price: naira(service.priceKobo),
        deposit: naira(service.depositKobo),
        staff: assigned ? assigned.name : 'Unassigned',
        status: service.status,
        desc: service.description || ''
      };
    });

    var bookingsList = data.bookings.map(function (booking) {
      var service = servicesById[booking.serviceId];
      var assigned = booking.staffId ? staffById[booking.staffId] : null;
      return {
        id: booking.reference,
        apiId: booking.id,
        apiStatus: booking.status,
        clientName: booking.clientName,
        clientPhone: booking.clientPhone || '',
        clientEmail: booking.clientEmail || '',
        serviceName: service ? service.name : 'Service',
        dateSlot: formatSlot(booking.startsAt),
        startsAt: booking.startsAt,
        staff: assigned ? assigned.name : 'Unassigned',
        totalPrice: naira(booking.priceKobo),
        depositPaid: naira(booking.depositKobo),
        balanceDue: naira(booking.priceKobo - booking.depositKobo),
        status: bookingStatus(booking),
        source: booking.source === 'walk_in' ? 'Walk-in' : 'Online',
        notes: booking.notes || ''
      };
    });

    var invoicesList = data.invoices.map(function (invoice) {
      var total = naira(invoice.amountKobo);
      var paid = naira(invoice.paidKobo);
      return {
        id: invoice.id,
        number: invoice.number,
        clientName: invoice.clientName,
        description: invoice.description,
        total: total,
        paid: paid,
        balance: Math.max(total - paid, 0),
        status: invoiceStatus(invoice.status),
        issuedAt: invoice.issuedAt
      };
    });

    var conversationsList = data.conversations.map(function (conversation) {
      return {
        id: conversation.id,
        channel: conversation.channel,
        sender: conversation.contactName,
        phone: conversation.contactPhone || '',
        email: conversation.contactEmail || '',
        handle: conversation.contactHandle || '',
        subject: conversation.subject || '',
        status: conversation.status,
        unreadCount: conversation.unreadCount || 0,
        lastMessageAt: conversation.lastMessageAt,
        time: relativeTime(conversation.lastMessageAt),
        message: conversation.lastMessage ? conversation.lastMessage.body : '',
        lastDirection: conversation.lastMessage ? conversation.lastMessage.direction : 'inbound'
      };
    });
    var agentConversation = conversationsList.find(function (conversation) {
      return conversation.channel === 'agent';
    });

    var paymentsList = data.payments.map(function (payment) {
      return {
        id: payment.id,
        reference: payment.reference,
        amount: naira(payment.amountKobo),
        currency: payment.currency,
        status: payment.status,
        channel: payment.channel || 'Gateway',
        paidAt: payment.paidAt
          ? new Date(payment.paidAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
          : ''
      };
    });

    var photos = data.portfolio.map(function (item) {
      var service = item.serviceId ? servicesById[item.serviceId] : null;
      return {
        id: item.id,
        title: item.title,
        serviceId: item.serviceId || '',
        serviceName: service ? service.name : 'Unattached',
        category: 'Lookbook',
        src: item.imageUrl,
        isCover: Boolean(item.isCover),
        caption: item.caption || ''
      };
    });

    return {
      name: merchant.name,
      slug: merchant.slug,
      trade: storeTrade(merchant.trade),
      location: merchant.location || '',
      bio: merchant.bio || '',
      phone: merchant.phone || '',
      email: merchant.contactEmail || '',
      timezone: merchant.timezone || 'Africa/Lagos',
      currency: merchant.currency || 'NGN',
      inboxMode: merchant.inboxMode === 'auto' ? 'routine' : 'draft',
      customDomain: merchant.customDomain || '',
      customDomainVerified: Boolean(merchant.customDomainVerified),
      publishedAt: merchant.publishedAt,
      lastPublishedAt: formatPublished(merchant.publishedAt),
      hasUnpublishedChanges: Boolean(merchant.hasUnpublishedChanges),
      servicesList: servicesList,
      bookingsList: bookingsList,
      invoicesList: invoicesList,
      conversations: conversationsList,
      availability: data.availability,
      paymentsList: paymentsList,
      photos: photos,
      agentConversationId: agentConversation ? agentConversation.id : null,
      currentUser: data.currentUser
        ? { id: data.currentUser.id, name: data.currentUser.name, role: data.currentUser.role }
        : null,
      notifications: data.notifications || [],
      staffList: data.staff.map(function (member) {
        return {
          id: member.id,
          name: member.name,
          email: member.email,
          phone: member.phone || '',
          role: member.role,
          status: member.status,
          lastLoginAt: member.lastLoginAt
        };
      })
    };
  }

  function attachActions() {
    window.VelaLive = {
      refresh: function () {
        window.location.reload();
      },
      patchMerchant: function (patch) {
        return A.request('/api/merchant', { method: 'PATCH', body: patch });
      },
      publish: function () {
        return A.request('/api/merchant/publish', { method: 'POST' });
      },
      createService: function (service) {
        return A.request('/api/services', { method: 'POST', body: service });
      },
      updateService: function (id, service) {
        return A.request('/api/services/' + encodeURIComponent(id), { method: 'PATCH', body: service });
      },
      createWalkIn: function (booking) {
        return A.request('/api/bookings/walk-in', { method: 'POST', body: booking });
      },
      rescheduleBooking: function (id, startsAt) {
        return A.request('/api/bookings/' + encodeURIComponent(id) + '/reschedule', {
          method: 'POST',
          body: { startsAt: startsAt }
        });
      },
      cancelBooking: function (id, reason) {
        return A.request('/api/bookings/' + encodeURIComponent(id) + '/cancel', {
          method: 'POST',
          body: { reason: reason || undefined }
        });
      },
      createPortfolioItem: function (item) {
        return A.request('/api/portfolio', { method: 'POST', body: item });
      },
      deletePortfolioItem: function (id) {
        return A.request('/api/portfolio/' + encodeURIComponent(id), { method: 'DELETE' });
      },
      saveAvailability: function (rules) {
        return A.request('/api/availability/rules', { method: 'PUT', body: rules });
      },
      setMerchantDomain: function (domain) {
        return A.request('/api/merchant/domain', { method: 'POST', body: { domain: domain } });
      },
      verifyMerchantDomain: function () {
        return A.request('/api/merchant/domain/verify', { method: 'POST' });
      },
      getConversation: function (id) {
        return A.request('/api/conversations/' + encodeURIComponent(id));
      },
      createConversation: function (conversation) {
        return A.request('/api/conversations', { method: 'POST', body: conversation });
      },
      sendMessage: function (id, body, author) {
        return A.request('/api/conversations/' + encodeURIComponent(id) + '/messages', {
          method: 'POST',
          body: { body: body, author: author || 'merchant' }
        });
      },
      markConversationRead: function (id) {
        return A.request('/api/conversations/' + encodeURIComponent(id) + '/read', { method: 'POST' });
      },
      setConversationStatus: function (id, status) {
        return A.request('/api/conversations/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: { status: status }
        });
      },
      setServiceArchived: function (id, archived) {
        return A.request('/api/services/' + encodeURIComponent(id) + '/' + (archived ? 'archive' : 'restore'), {
          method: 'POST'
        });
      },
      listStaff: function () {
        return A.request('/api/staff');
      },
      inviteStaff: function (member) {
        return A.request('/api/staff', { method: 'POST', body: member });
      },
      updateStaff: function (id, patch) {
        return A.request('/api/staff/' + encodeURIComponent(id), { method: 'PATCH', body: patch });
      },
      removeStaff: function (id) {
        return A.request('/api/staff/' + encodeURIComponent(id), { method: 'DELETE' });
      },
      listNotifications: function () {
        return A.request('/api/notifications?limit=20');
      },
      markNotificationRead: function (id) {
        return A.request('/api/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST' });
      },
      markAllNotificationsRead: function () {
        return A.request('/api/notifications/read-all', { method: 'POST' });
      }
    };
  }

  function loadWorkspace() {
    var script = document.createElement('script');
    script.src = '/dashboard/workspace.js';
    document.body.appendChild(script);
  }

  async function boot() {
    try {
      var live = toWorkspace(await fetchLive());
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.assign(readStored(), live)));
      attachActions();
      window.VelaLive.ready = true;
    } catch (error) {
      window.VelaLive = {
        error: error,
        refresh: function () {
          window.location.reload();
        }
      };
      if (error && error.status === 401) {
        window.location.replace('/login?returnTo=' + encodeURIComponent('/dashboard'));
        return;
      }
    }
    loadWorkspace();
  }

  if (A) boot();
  else window.location.replace('/login');
})();

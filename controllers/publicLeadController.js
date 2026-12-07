const Lead = require('../models/Lead');
const LeadSource = require('../models/LeadSource');
const LeadStage = require('../models/LeadStage');
const LeadActivity = require('../models/LeadActivity');
const { CREATED_VIA, ACTIVITY_TYPES } = require('../config/constants');
const { sendResponse } = require('../utils/response');

const TRACKING_PARAM_REGEX = /^(utm_.+|gclid|fbclid)$/i;

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    return null;
  }
  return digits.slice(-10);
}

function stripQueryKeepTracking(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    const kept = new URLSearchParams();
    for (const [k, v] of parsed.searchParams.entries()) {
      if (TRACKING_PARAM_REGEX.test(k)) {
        kept.append(k, v);
      }
    }
    const qs = kept.toString();
    parsed.search = qs ? `?${qs}` : '';
    return parsed.toString();
  } catch {
    const qIdx = trimmed.indexOf('?');
    if (qIdx === -1) return trimmed;
    const base = trimmed.slice(0, qIdx);
    const rawQuery = trimmed.slice(qIdx + 1);
    const params = new URLSearchParams(rawQuery);
    const kept = new URLSearchParams();
    for (const [k, v] of params.entries()) {
      if (TRACKING_PARAM_REGEX.test(k)) {
        kept.append(k, v);
      }
    }
    const qs = kept.toString();
    return qs ? `${base}?${qs}` : base;
  }
}

function sanitizeTouchObject(touch) {
  if (!touch || typeof touch !== 'object') return null;
  const cleaned = {};
  for (const [k, v] of Object.entries(touch)) {
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (!str) continue;
    if (k === 'referrer' || k === 'landingPage') {
      cleaned[k] = stripQueryKeepTracking(str);
    } else {
      cleaned[k] = str;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

function extractHostname(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return '';
  try {
    return new URL(urlStr.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isDomainOrSubdomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

function isSearchEngineHost(host) {
  if (!host) return false;
  if (isDomainOrSubdomain(host, 'bing.com') || isDomainOrSubdomain(host, 'duckduckgo.com')) {
    return true;
  }
  return /(?:^|\.)google\.[a-z.]+$/.test(host);
}

const SOCIAL_DOMAINS = [
  'facebook.com',
  'fb.com',
  'instagram.com',
  'linkedin.com',
  'youtube.com',
  'youtu.be',
  'twitter.com',
  'x.com',
  't.co',
];

function isSocialHost(host) {
  if (!host) return false;
  return SOCIAL_DOMAINS.some((domain) => isDomainOrSubdomain(host, domain));
}

function pickTrackingInput(current, lastTouch, firstTouch) {
  const normalizeCurrent = {
    utmSource: current.utmSource ? current.utmSource.trim().toLowerCase() : '',
    utmMedium: current.utmMedium ? current.utmMedium.trim().toLowerCase() : '',
    utmCampaign: current.utmCampaign ? current.utmCampaign.trim() : '',
    utmContent: current.utmContent ? current.utmContent.trim() : '',
    gclid: current.gclid ? current.gclid.trim() : '',
    fbclid: current.fbclid ? current.fbclid.trim() : '',
    referrer: current.referrer ? current.referrer.trim() : '',
  };

  const hasCurrent = Object.values(normalizeCurrent).some(Boolean);
  if (hasCurrent) return normalizeCurrent;

  const fromTouch = (t) => {
    if (!t || typeof t !== 'object') return null;
    const obj = {
      utmSource: t.utm_source ? String(t.utm_source).trim().toLowerCase() : '',
      utmMedium: t.utm_medium ? String(t.utm_medium).trim().toLowerCase() : '',
      utmCampaign: t.utm_campaign ? String(t.utm_campaign).trim() : '',
      utmContent: t.utm_content ? String(t.utm_content).trim() : '',
      gclid: t.gclid ? String(t.gclid).trim() : '',
      fbclid: t.fbclid ? String(t.fbclid).trim() : '',
      referrer: t.referrer ? String(t.referrer).trim() : '',
    };
    return Object.values(obj).some(Boolean) ? obj : null;
  };

  return fromTouch(lastTouch) || fromTouch(firstTouch) || normalizeCurrent;
}

function resolveMappedSourceName(tracking) {
  const { utmSource, utmMedium, gclid, fbclid, referrer } = tracking;
  const hasAnyUtm = Boolean(
    utmSource || utmMedium || tracking.utmCampaign || tracking.utmContent
  );

  if (gclid || (utmSource === 'google' && (utmMedium === 'cpc' || utmMedium === 'paid'))) {
    return 'Google Ads';
  }
  if (
    fbclid ||
    (['facebook', 'instagram', 'fb', 'ig'].includes(utmSource) &&
      (utmMedium === 'paid' || utmMedium === 'cpc'))
  ) {
    return 'Facebook Ads';
  }
  if (utmSource === 'indiamart') {
    return 'IndiaMART';
  }
  if (utmSource === 'whatsapp') {
    return 'WhatsApp';
  }

  const refHost = extractHostname(referrer);
  if (!hasAnyUtm && isSearchEngineHost(refHost)) {
    return 'Organic Search';
  }
  if (isSocialHost(refHost)) {
    return 'Social Media';
  }
  return 'Direct';
}

async function resolveActiveSource(mappedName) {
  const activeSources = await LeadSource.find({ isActive: true }, '_id name sortOrder')
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();

  if (activeSources.length === 0) {
    return null;
  }

  const byLower = new Map(activeSources.map((s) => [s.name.trim().toLowerCase(), s]));
  return (
    byLower.get(mappedName.toLowerCase()) ||
    byLower.get('website') ||
    byLower.get('other') ||
    activeSources[0]
  );
}

function composeLeadNotes({ service, budget, company, message }) {
  const prefixLines = [];
  if (service) prefixLines.push(`Service: ${service}`);
  if (budget) prefixLines.push(`Budget: ${budget}`);
  if (company) prefixLines.push(`Company: ${company}`);

  const prefix = prefixLines.join('\n');
  if (!message) {
    return prefix ? prefix.slice(0, 1000) : null;
  }

  const msgPrefix = prefix ? `${prefix}\nMessage: ` : 'Message: ';
  const maxMsgLen = 1000 - msgPrefix.length;
  if (maxMsgLen <= 0) {
    return prefix.slice(0, 1000);
  }
  const truncatedMsg = message.length > maxMsgLen ? message.slice(0, maxMsgLen) : message;
  return `${msgPrefix}${truncatedMsg}`;
}

function buildTrackingMeta(tracking, sourceName) {
  const meta = {
    createdVia: CREATED_VIA.WEBSITE_FORM,
    sourceName,
  };
  if (tracking.utmSource) meta.utmSource = tracking.utmSource;
  if (tracking.utmMedium) meta.utmMedium = tracking.utmMedium;
  if (tracking.utmCampaign) meta.utmCampaign = tracking.utmCampaign;
  if (tracking.utmContent) meta.utmContent = tracking.utmContent;
  if (tracking.gclid) meta.gclid = tracking.gclid;
  if (tracking.fbclid) meta.fbclid = tracking.fbclid;
  if (tracking.referrer) meta.referrer = stripQueryKeepTracking(tracking.referrer);
  return meta;
}

async function createPublicLead(req, res) {
  try {
    const {
      hp_token: hpToken,
      name,
      phone,
      email,
      company,
      service,
      budget,
      message,
      pageUrl,
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      gclid,
      fbclid,
      referrer,
      landingPage,
      firstTouch,
      lastTouch,
      externalRef,
    } = req.body;

    // Honeypot triggered -> silently return success without creating anything
    if (hpToken && hpToken.trim() !== '') {
      return sendResponse(res, 200, true, 'Thank you', null);
    }

    const phoneNormalized = normalizePhone(phone);
    if (!phoneNormalized) {
      return sendResponse(
        res,
        400,
        false,
        'Phone number must contain between 10 and 15 digits',
        null
      );
    }

    // Idempotency check via externalRef
    if (externalRef) {
      const existingByRef = await Lead.findOne({ externalRef }, '_id').lean();
      if (existingByRef) {
        return sendResponse(res, 200, true, 'Thank you', null);
      }
    }

    const normalizedEmail = email ? email.trim().toLowerCase() : null;
    const cleanFirstTouch = sanitizeTouchObject(firstTouch);
    const cleanLastTouch = sanitizeTouchObject(lastTouch);

    const trackingInput = pickTrackingInput(
      { utmSource, utmMedium, utmCampaign, utmContent, gclid, fbclid, referrer },
      cleanLastTouch,
      cleanFirstTouch
    );
    const mappedSourceName = resolveMappedSourceName(trackingInput);
    const [sourceDoc, defaultStage] = await Promise.all([
      resolveActiveSource(mappedSourceName),
      LeadStage.findOne({ isDefault: true, isActive: true }, '_id name').lean(),
    ]);

    if (!sourceDoc || !defaultStage) {
      console.error('Public lead capture misconfigured: missing active source or default stage');
      return sendResponse(res, 500, false, 'Something went wrong', null);
    }

    const dupOr = [{ phoneNormalized }];
    if (normalizedEmail) {
      dupOr.push({ email: normalizedEmail });
    }

    const existingLead = await Lead.findOne({ isDeleted: false, $or: dupOr }, '_id').lean();
    if (existingLead) {
      try {
        await LeadActivity.create({
          lead: existingLead._id,
          actor: null,
          type: ACTIVITY_TYPES.LEAD_RESUBMITTED,
          text: 'Lead resubmitted via website form',
          meta: buildTrackingMeta(trackingInput, sourceDoc.name),
        });
      } catch (actErr) {
        console.error('Failed to record lead_resubmitted activity:', actErr.message);
      }
      return sendResponse(res, 200, true, 'Thank you', null);
    }

    const cleanLandingPage = stripQueryKeepTracking(landingPage || pageUrl || '');
    const cleanReferrer = stripQueryKeepTracking(referrer || '');
    const composedNotes = composeLeadNotes({
      service: service || '',
      budget: budget || '',
      company: company || '',
      message: message || '',
    });

    let createdLead;
    try {
      createdLead = await Lead.create({
        name,
        phone,
        phoneNormalized,
        email: normalizedEmail,
        company: company || null,
        notes: composedNotes,
        source: sourceDoc._id,
        stage: defaultStage._id,
        stageChangedAt: new Date(),
        assignedTo: null,
        assignedAt: null,
        assignedBy: null,
        createdBy: null,
        utmSource: utmSource || null,
        utmMedium: utmMedium || null,
        utmCampaign: utmCampaign || null,
        utmContent: utmContent || null,
        gclid: gclid || null,
        fbclid: fbclid || null,
        referrer: cleanReferrer,
        landingPage: cleanLandingPage,
        createdVia: CREATED_VIA.WEBSITE_FORM,
        firstTouch: cleanFirstTouch,
        lastTouch: cleanLastTouch,
        ...(externalRef ? { externalRef } : {}),
      });
    } catch (err) {
      if (err && err.code === 11000) {
        if (err.keyPattern?.externalRef || String(err.message).includes('externalRef')) {
          return sendResponse(res, 200, true, 'Thank you', null);
        }
        const racedLead = await Lead.findOne({ isDeleted: false, $or: dupOr }, '_id').lean();
        if (racedLead) {
          try {
            await LeadActivity.create({
              lead: racedLead._id,
              actor: null,
              type: ACTIVITY_TYPES.LEAD_RESUBMITTED,
              text: 'Lead resubmitted via website form',
              meta: buildTrackingMeta(trackingInput, sourceDoc.name),
            });
          } catch (actErr) {
            console.error('Failed to record raced lead_resubmitted activity:', actErr.message);
          }
        }
        return sendResponse(res, 200, true, 'Thank you', null);
      }
      throw err;
    }

    try {
      await LeadActivity.create({
        lead: createdLead._id,
        actor: null,
        type: ACTIVITY_TYPES.LEAD_CREATED,
        text: null,
        meta: {
          createdVia: CREATED_VIA.WEBSITE_FORM,
          sourceName: sourceDoc.name,
          stageName: defaultStage.name,
        },
      });
    } catch (actErr) {
      console.error('Failed to record public lead_created activity:', actErr.message);
    }

    return sendResponse(res, 200, true, 'Thank you', null);
  } catch (err) {
    console.error('Public lead capture failed:', err?.message || 'Unknown error');
    return sendResponse(res, 500, false, 'Something went wrong', null);
  }
}

module.exports = {
  createPublicLead,
};

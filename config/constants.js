const ROLES = Object.freeze({
  ADMIN: 'admin',
  MANAGER: 'manager',
  SALES: 'sales',
});

const ROLE_LIST = Object.freeze(Object.values(ROLES));

const STAGE_TYPES = Object.freeze({
  OPEN: 'open',
  WON: 'won',
  LOST: 'lost',
});

const STAGE_TYPE_LIST = Object.freeze(Object.values(STAGE_TYPES));

const CREATED_VIA = Object.freeze({
  MANUAL: 'manual',
  WEBSITE_FORM: 'website_form',
  FACEBOOK_ADS: 'facebook_ads',
  GOOGLE_ADS: 'google_ads',
  INDIAMART: 'indiamart',
  IMPORT: 'import',
});

const CREATED_VIA_LIST = Object.freeze(Object.values(CREATED_VIA));

const ACTIVITY_TYPES = Object.freeze({
  NOTE: 'note',
  LEAD_CREATED: 'lead_created',
  LEAD_RESUBMITTED: 'lead_resubmitted',
  LEAD_UPDATED: 'lead_updated',
  STAGE_CHANGED: 'stage_changed',
  ASSIGNED: 'assigned',
  UNASSIGNED: 'unassigned',
  LEAD_DELETED: 'lead_deleted',
  FOLLOWUP_CREATED: 'followup_created',
  FOLLOWUP_UPDATED: 'followup_updated',
  FOLLOWUP_COMPLETED: 'followup_completed',
  FOLLOWUP_CANCELLED: 'followup_cancelled',
});

const ACTIVITY_TYPE_LIST = Object.freeze(Object.values(ACTIVITY_TYPES));

const FOLLOW_UP_TYPES = Object.freeze({
  CALL: 'call',
  WHATSAPP: 'whatsapp',
  EMAIL: 'email',
  MEETING: 'meeting',
  OTHER: 'other',
});

const FOLLOW_UP_TYPE_LIST = Object.freeze(Object.values(FOLLOW_UP_TYPES));

const FOLLOW_UP_STATUSES = Object.freeze({
  PENDING: 'pending',
  DONE: 'done',
  CANCELLED: 'cancelled',
});

const FOLLOW_UP_STATUS_LIST = Object.freeze(Object.values(FOLLOW_UP_STATUSES));

const BCRYPT_SALT_ROUNDS = 10;

module.exports = {
  ROLES,
  ROLE_LIST,
  STAGE_TYPES,
  STAGE_TYPE_LIST,
  CREATED_VIA,
  CREATED_VIA_LIST,
  ACTIVITY_TYPES,
  ACTIVITY_TYPE_LIST,
  FOLLOW_UP_TYPES,
  FOLLOW_UP_TYPE_LIST,
  FOLLOW_UP_STATUSES,
  FOLLOW_UP_STATUS_LIST,
  BCRYPT_SALT_ROUNDS,
};

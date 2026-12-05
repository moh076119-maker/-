export type UserRole = 'seeker' | 'provider' | 'admin';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  role: UserRole;
  city: string | null;
  area: string | null;
  phone: string | null;
  isActive: boolean;
  authProvider: 'password' | 'google';
  createdAt: string;
}

export interface ProviderProfile {
  id: number;
  profileId: number;
  primaryProfession: string;
  bio: string | null;
  yearsExperience: number;
  city: string;
  area: string;
  neighborhood: string | null;
  acceptingRequests: boolean;
  matchAppearancesCount: number;
  createdAt: string;
}

export interface ProviderSkillItem {
  id: number;
  skillId: number;
  skillName: string;
  serviceTitle: string;
  description: string | null;
  yearsExperience: number | null;
}

export interface AvailabilitySlot {
  id: number;
  providerId: number;
  scheduleType: 'weekly' | 'exception' | 'break' | 'day_off';
  dayOfWeek: number | null;
  specificDate: string | null;
  startTime: string | null;
  endTime: string | null;
  isAvailable: boolean;
  note: string | null;
}

export interface MatchCandidate {
  id: number;
  providerId: number;
  providerName: string;
  primaryProfession: string;
  yearsExperience: number;
  city: string;
  area: string;
  bio: string | null;
  matchScore: number;
  isAvailable: boolean;
  unavailabilityReason: string | null;
  nextAvailableDate: string | null;
  nextAvailableTime: string | null;
  nextAvailableEndTime: string | null;
  matchReasons: string[];
  scoreBreakdown: {
    skill: number;
    experience: number;
    location: number;
    availability: number;
  } | null;
  status: string;
}

export interface NearbySuggestion {
  city: string;
  distanceKm: number;
  service: string;
  providerId: number;
  providerName: string;
  primaryProfession: string;
}

export interface ServiceRequestItem {
  id: number;
  requestUuid: string;
  seekerProfileId: number | null;
  guestName?: string | null;
  guestContact?: string | null;
  rawDescription: string;
  city: string;
  area: string | null;
  requestedDate: string;
  requestedTime: string;
  additionalDetails: string | null;
  extractedService: string | null;
  extractedSkills: string[];
  extractedLocation: string | null;
  needsClarification: boolean;
  clarificationQuestion: string | null;
  status: string;
  confirmedProviderId: number | null;
  analysisSource: string | null;
  errorMessage: string | null;
  createdAt: string;
  availableMatches: MatchCandidate[];
  unavailableMatches: MatchCandidate[];
  nearbySuggestion?: NearbySuggestion | null;
  nearbyDecision?: 'accepted' | 'rejected' | null;
  seekerName?: string;
  seekerEmail?: string;
}

export interface ProviderOpportunity {
  matchId: number;
  requestId: number;
  seekerName: string;
  seekerContact?: string | null;
  rawDescription: string;
  extractedService: string | null;
  city: string;
  area: string | null;
  requestedDate: string;
  requestedTime: string;
  requestStatus: string;
  matchScore: number;
  isAvailable: boolean;
  matchReasons: string[];
  matchStatus: string;
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  profileId: number;
  title: string;
  message: string;
  type: string;
  relatedRequestId: number | null;
  isRead: boolean;
  createdAt: string;
}

export interface AdminOverviewData {
  kpis: {
    totalUsers: number;
    totalSeekers: number;
    totalProviders: number;
    totalRequests: number;
    matchedRequests: number;
    unavailableRequests: number;
    successfulMatchesCount: number;
    avgMatchScore: number;
    activeProvidersCount: number;
  };
  analytics: {
    hasSufficientData: boolean;
    topServices: Array<{ label: string; count: number }>;
    topLocations: Array<{ label: string; count: number }>;
    topDemandedSkills: Array<{ label: string; count: number }>;
    requestsByTimePeriod: Array<{ label: string; count: number }>;
    skillGaps: Array<{
      skill: string;
      demandCount: number;
      supplyCount: number;
      gapScore: number;
    }>;
    suitableRate: number;
    unavailableRate: number;
  };
}

export interface AdminUserItem extends UserProfile {
  providerDetails: (ProviderProfile & {
    skills: Array<{ providerId: number; skillName: string; serviceTitle: string }>;
  }) | null;
}

export interface AutomationLogItem {
  id: number;
  operationUuid: string;
  requestId: number | null;
  source: string;
  eventType: string;
  status: string;
  errorMessage: string | null;
  createdAt: string;
}

export interface IntegrationConfigData {
  n8nEnabled: boolean;
  n8nWebhookUrl: string | null;
  geminiEnabled: boolean;
  hasGeminiApiKey: boolean;
  hasN8nSecret: boolean;
  hasEnvN8nUrl: boolean;
}

export type AdminRole = 'owner' | 'manager' | 'supervisor';

export type AdminPermission =
  | 'requests.view'
  | 'requests.update_status'
  | 'requests.reply'
  | 'requests.edit'
  | 'requests.delete'
  | 'providers.view'
  | 'providers.approve'
  | 'providers.suspend'
  | 'providers.edit'
  | 'reports.view'
  | 'staff.manage'
  | 'settings.manage'
  | 'audit.view'
  | 'complaints.view'
  | 'complaints.reply'
  | 'staff_chat.access';

export interface StaffMemberItem {
  id: string;
  firebaseUid?: string | null;
  email: string;
  displayName: string;
  role: AdminRole;
  status: 'active' | 'suspended';
  invitedBy?: string | null;
  createdAt: string;
  updatedAt?: string;
  lastLoginAt: string | null;
}

export interface AdminMeResponse {
  staff: StaffMemberItem;
  permissions: AdminPermission[];
}

export interface AuditLogItem {
  id: number;
  actorStaffId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
  actorName: string | null;
  actorEmail: string | null;
  actorRole: string | null;
}

export interface PublicProfessionProviderSkill {
  skillName: string;
  serviceTitle: string;
  description: string | null;
}

export interface PublicProfessionProviderItem {
  providerId: number;
  fullName: string;
  primaryProfession: string;
  bio: string | null;
  yearsExperience: number;
  city: string;
  area: string;
  neighborhood: string | null;
  acceptingRequests: boolean;
  skills: PublicProfessionProviderSkill[];
}

export interface ProfessionGroupItem {
  profession: string;
  providersCount: number;
  availableCount: number;
  providers: PublicProfessionProviderItem[];
}

export type ComplaintStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

export interface PublicComplaintMessage {
  id: number;
  complaintId: number;
  senderType: 'user' | 'staff';
  senderDisplayName: string; // Masked to 'إدارة الموقع' for staff replies
  body: string;
  createdAt: string;
}

export interface PublicComplaintItem {
  id: number;
  ticketCode: string;
  reporterName: string;
  reporterContact: string | null;
  subject: string;
  relatedRequestUuid: string | null;
  status: ComplaintStatus;
  createdAt: string;
  updatedAt: string;
  messages: PublicComplaintMessage[];
}

export interface AdminComplaintMessage {
  id: number;
  complaintId: number;
  senderType: 'user' | 'staff';
  staffMemberId: string | null;
  senderDisplayName: string;
  senderRole: AdminRole | null;
  body: string;
  createdAt: string;
}

export interface AdminComplaintItem {
  id: number;
  ticketCode: string;
  profileId: number | null;
  reporterName: string;
  reporterContact: string | null;
  subject: string;
  relatedRequestUuid: string | null;
  status: ComplaintStatus;
  createdAt: string;
  updatedAt: string;
  messages: AdminComplaintMessage[];
}

export interface StaffChatMemberSummary {
  id: string;
  displayName: string;
  role: AdminRole;
  status: 'active' | 'suspended';
  isOnline?: boolean;
}

export interface StaffChatMessageItem {
  id: number;
  staffMemberId: string;
  senderName: string;
  senderRole: AdminRole;
  body: string;
  createdAt: string;
}

export interface StaffNotificationItem {
  id: number;
  staffMemberId: string;
  title: string;
  message: string;
  type: string;
  ticketCode: string | null;
  complaintId: number | null;
  isRead: boolean;
  createdAt: string;
}

// Imaging Session Detail Modal Component - Enhanced with S3 Backup Status
// CHANGES: Added S3 backup status badge/button in Session Summary card

window.ImagingSessionDetailModal = {
    template: `
        <div v-if="showDetailModal" data-dialog class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4" style="z-index: 250;">
            <div class="bg-white rounded-lg w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col">
                <!-- Modal Header with Starfield -->
                <div class="relative text-white p-4" style="min-height: 100px;">
                    <starfield-background :num-stars="30" :min-size="0.3" :max-size="0.7"></starfield-background>
                    <div class="relative z-10">
                        <div class="flex justify-between items-center">
                            <h2 class="text-xl font-bold">Imaging Session Details</h2>
                            <button data-dialog-close aria-label="Close" @click="closeSessionDetails" class="text-white hover:text-gray-200">
                                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
                                </svg>
                            </button>
                        </div>
                        <!-- Session ID (clickable to copy) -->
                        <div v-if="selectedSessionId" class="mt-2 text-sm">
                            <span class="text-gray-200 mr-2">🆔 Session ID:</span>
                            <code @click="copySessionIdToClipboard" 
                                  class="bg-white bg-opacity-20 px-2 py-1 rounded cursor-pointer hover:bg-opacity-30 transition-colors"
                                  title="Click to copy session ID">
                                {{ selectedSessionId }}
                            </code>
                        </div>
                    </div>
                </div>

                <!-- Modal Body -->
                <div class="flex-1 overflow-y-auto p-6" style="max-height: calc(90vh - 200px);">
                    <!-- Loading State -->
                    <div v-if="loadingDetails" class="flex justify-center items-center py-12">
                        <div class="spinner"></div>
                        <span class="ml-3 text-gray-600">Loading session details...</span>
                    </div>

                    <!-- Error State -->
                    <div v-else-if="detailsError" class="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700">
                        <strong>Error:</strong> {{ detailsError }}
                    </div>

                    <!-- Session Details Content -->
                    <div v-else-if="sessionDetails" class="space-y-6">
                        <!-- Session-Level Summary -->
                        <div class="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-lg p-6 border border-blue-200">
                            <div class="flex justify-between items-start mb-4">
                                <h3 class="text-xl font-bold text-blue-900">Session Summary</h3>
                                <div class="flex items-center space-x-2">
        
                                    <!-- S3 Backup Status Badge -->
                                    <div v-if="s3BackupEnabled && !s3BackupError" class="flex items-center">
                                        <!-- Loading state -->
                                        <span v-if="loadingBackupStatus" 
                                              class="px-3 py-1 rounded-full text-sm font-medium bg-gray-100 text-gray-600">
                                            <svg class="animate-spin inline-block h-4 w-4 mr-1" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                                                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                            </svg>
                                            Checking...
                                        </span>
                                        
                                        <!-- Backing up state (in progress) -->
                                        <span v-else-if="backupInProgress" 
                                              class="px-3 py-1 rounded-full text-sm font-medium bg-blue-100 text-blue-700 cursor-default">
                                            <svg class="animate-spin inline-block h-4 w-4 mr-1" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                                                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                            </svg>
                                            Backing up...
                                        </span>
                                        
                                        <!-- Backed up state (complete) - UPDATED: Cloud with checkmark icon -->
                                        <span v-else-if="isBackedUp" 
                                              class="px-3 py-1 rounded-full text-sm font-medium bg-green-100 text-green-700 cursor-default">
                                            <!-- Cloud with checkmark icon (UPDATED) -->
                                            <svg class="inline-block h-4 w-4 mr-1" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z" />
                                                <!-- Checkmark overlay -->
                                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M9 12l2 2 4-4" />
                                            </svg>
                                            Backed Up
                                        </span>
                                        
                                        <!-- Ready to backup (clickable) - UPDATED: Yellow background -->
                                        <button v-else
                                                @click="backupSession"
                                                :disabled="backingUp"
                                                class="px-3 py-1 rounded-full text-sm font-medium bg-yellow-100 text-yellow-800 hover:bg-yellow-200 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed">
                                            <svg v-if="backingUp" class="animate-spin inline-block h-4 w-4 mr-1" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                                <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                                                <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                            </svg>
                                            <span v-else>
                                                <svg class="inline-block h-4 w-4 mr-1" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                                                </svg>
                                            </span>
                                            Backup to S3
                                        </button>
                                    </div>

                                    <!-- S3 Service Error State -->
                                    <div v-else-if="s3BackupError" class="flex items-center">
                                        <span class="px-3 py-1 rounded-full text-sm font-medium bg-red-100 text-red-700 cursor-default">
                                            <svg class="inline-block h-4 w-4 mr-1" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                            </svg>
                                            S3 Unavailable
                                        </span>
                                    </div>
                         
                                    <!-- Edit Notes Button -->
                                    <button @click="openMarkdownEditor" class="btn btn-green text-sm">
                                        📝 Edit Notes
                                    </button>
                                </div>
                            </div>
                            
                            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
                                <div>
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">Date</p>
                                    <p class="text-lg font-semibold text-gray-900">{{ sessionDetails.session.session_date }}</p>
                                </div>
                                <div>
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">Camera</p>
                                    <p class="text-lg font-semibold text-gray-900">{{ sessionDetails.session.camera || 'N/A' }}</p>
                                </div>
                                <div>
                                    <p class="text-xs text-gray-600 uppercase tracking-wide">Telescope</p>
                                    <p class="text-lg font-semibold text-gray-900">{{ sessionDetails.session.telescope || 'N/A' }}</p>
                                </div>
                            </div>
        
                            <!-- Statistics Cards -->
                            <div class="grid grid-cols-2 md:grid-cols-5 gap-3 mt-4">
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-blue-600">{{ sessionDetails.summary.total_files }}</div>
                                    <div class="text-xs text-gray-600">Total Files</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-blue-500">{{ sessionDetails.summary.frame_types['LIGHT'] || 0 }}</div>
                                    <div class="text-xs text-gray-600">Light Frames</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-gray-600">{{ sessionDetails.summary.frame_types['DARK'] || 0 }}</div>
                                    <div class="text-xs text-gray-600">Dark Frames</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-yellow-600">{{ sessionDetails.summary.frame_types['FLAT'] || 0 }}</div>
                                    <div class="text-xs text-gray-600">Flat Frames</div>
                                </div>
                                <div class="bg-white rounded-lg p-3 text-center shadow-sm">
                                    <div class="text-2xl font-bold text-purple-600">{{ sessionDetails.summary.frame_types['BIAS'] || 0 }}</div>
                                    <div class="text-xs text-gray-600">Bias Frames</div>
                                </div>
                            </div>

                            <!-- Total Imaging Time -->
                            <div class="mt-4 bg-white rounded-lg p-3 flex items-center justify-between shadow-sm">
                                <span class="text-sm font-medium text-gray-700">Total Imaging Time:</span>
                                <span class="text-xl font-bold text-indigo-600">{{ getTotalImagingTime() }}</span>
                            </div>
                        </div>

                        <!-- Objects Section -->
                        <div v-for="obj in sessionDetails.summary.objects" :key="obj.name" class="bg-white border border-gray-200 rounded-lg overflow-hidden shadow-sm">
                            <div class="bg-gradient-to-r from-gray-50 to-gray-100 px-6 py-4 border-b border-gray-200">
                                <div class="flex flex-wrap justify-between items-center gap-2">
                                    <div class="flex flex-wrap items-center gap-2">
                                        <h4 class="text-lg font-bold text-gray-900">🔭 {{ obj.display_name }}</h4>
                                        <span v-if="obj.new_data" class="dash-pill" :style="NEW_DATA.style">New data</span>
                                        <span v-if="obj.lights" class="dash-pill" :style="lightsUse(obj.lights, obj.used_lights).style">{{ lightsUse(obj.lights, obj.used_lights).label }}</span>
                                    </div>
                                    <div class="flex space-x-2">
                                        <button @click="addObjectToNewSession(obj)" 
                                                class="px-3 py-1 bg-green-500 hover:bg-green-600 text-white text-sm rounded transition">
                                            ➕ New Set
                                        </button>
                                        <button @click="addObjectToExistingSession(obj)" 
                                                class="px-3 py-1 bg-blue-500 hover:bg-blue-600 text-white text-sm rounded transition">
                                            📋 Add to Existing Set
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <div class="p-6">
                                <sky-picture v-if="sky[obj.name]" class="mb-6" :sky="sky[obj.name]" :alt="'Light frame of ' + obj.display_name"
                                             :src="$root.thumbnail.imagingSession(selectedSessionId, obj.name) + '&large=true'"></sky-picture>
                                <div class="flex flex-wrap gap-6">
                                    <dash-picture v-if="!sky[obj.name]" class="rounded-lg" style="flex: 1 1 220px; max-width: 320px; align-self: flex-start"
                                                  :src="$root.thumbnail.imagingSession(selectedSessionId, obj.name)" :alt="'Light frame of ' + obj.display_name"></dash-picture>
                                    <table class="text-sm" style="flex: 2 1 280px; align-self: flex-start; display: table; width: auto; min-width: 0">
                                        <thead>
                                            <tr class="text-left text-gray-600 border-b border-gray-300">
                                                <th scope="col" class="py-2 pr-3 font-semibold">Filter</th>
                                                <th scope="col" class="py-2 pr-3 font-semibold">Exposures</th>
                                                <th scope="col" class="py-2 font-semibold text-right">Time</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            <tr v-for="filter in obj.filters" :key="filter.filter" class="border-b border-gray-100 align-top">
                                                <th scope="row" class="py-2 pr-3 font-semibold text-left break-words">{{ filter.filter }}</th>
                                                <td class="py-2 pr-3"><span v-for="exp in filter.exposure_breakdown" :key="exp.exposure" class="block">{{ exp.count }} × {{ exp.exposure }} s</span></td>
                                                <td class="py-2 text-right whitespace-nowrap">{{ formatExposureTime(filter.total_exposure) }}</td>
                                            </tr>
                                        </tbody>
                                        <tfoot>
                                            <tr class="font-bold">
                                                <th scope="row" class="py-2 pr-3 text-left">Total</th>
                                                <td class="py-2 pr-3">{{ obj.total_files }} {{ obj.total_files === 1 ? 'light' : 'lights' }}</td>
                                                <td class="py-2 text-right whitespace-nowrap">{{ getTotalObjectTime(obj) }}</td>
                                            </tr>
                                        </tfoot>
                                    </table>
                                </div>
                                <session-sky v-if="sky[obj.name]" :key="selectedSessionId + obj.name" class="mt-6" kind="imaging-session" :id="selectedSessionId" :target="obj.name"></session-sky>
                                <frame-quality v-if="quality?.targets[obj.name]" class="mt-6" :quality="quality.targets[obj.name]" :limits="quality.limits"></frame-quality>
                            </div>
                        </div>

                        <!-- Processing Sets Card -->
                        <div class="bg-gradient-to-br from-green-50 to-teal-50 p-6 rounded-lg border border-green-200">
                            <h4 class="text-lg font-semibold text-gray-800 mb-4">🎯 Used in Processing Sets</h4>
                            
                            <!-- Loading State -->
                            <div v-if="processingSessionsLoading" class="text-center py-4">
                                <div class="spinner inline-block"></div>
                                <span class="ml-2 text-gray-600 text-sm">Loading processing sets...</span>
                            </div>
                            
                            <!-- Processing Sets Table -->
                            <div v-else-if="processingSessions && processingSessions.length > 0">
                                <div class="bg-white p-3 rounded border border-green-200 overflow-x-auto">
                                    <table class="w-full text-sm font-mono border-collapse">
                                        <thead>
                                            <tr class="border-b-2 border-green-300">
                                                <th class="text-left py-2 px-3 font-semibold text-green-900">Processing Set</th>
                                                <th class="text-left py-2 px-3 font-semibold text-green-900">Status</th>
                                                <th class="text-left py-2 px-3 font-semibold text-green-900">Objects</th>
                                                <th class="text-right py-2 px-3 font-semibold text-green-900">Lights</th>
                                                <th class="text-right py-2 px-3 font-semibold text-green-900">Darks</th>
                                                <th class="text-right py-2 px-3 font-semibold text-green-900">Flats</th>
                                                <th class="text-right py-2 px-3 font-semibold text-green-900">Bias</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            <tr v-for="ps in processingSessions" :key="ps.session_id" 
                                                class="border-b border-green-100 hover:bg-green-50">
                                                <td class="py-2 px-3">
                                                    <a @click="viewProcessingSession(ps.session_id)" 
                                                       class="text-blue-600 hover:text-blue-800 hover:underline cursor-pointer">
                                                        {{ ps.name }}
                                                    </a>
                                                    <span v-if="!ps.lights" class="text-gray-500"> (calibration only)</span>
                                                </td>
                                                <td class="py-2 px-3">
                                                    <span :class="getStatusBadgeClass(ps.status)" 
                                                          class="inline-block px-2 py-0.5 rounded text-xs">
                                                        {{ formatStatus(ps.status) }}
                                                    </span>
                                                </td>
                                                <td class="py-2 px-3">{{ ps.objects }}</td>
                                                <td class="py-2 px-3 text-right">{{ ps.lights }}</td>
                                                <td class="py-2 px-3 text-right">{{ ps.darks }}</td>
                                                <td class="py-2 px-3 text-right">{{ ps.flats }}</td>
                                                <td class="py-2 px-3 text-right">{{ ps.bias }}</td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                            
                            <!-- No Processing Sets State -->
                            <div v-else class="text-gray-500 text-sm italic">
                                Files from this imaging session are not used in any processing sets yet.
                            </div>
                        </div>

                        <!-- Delete Confirmation Panel (inside scrollable body so it doesn't overflow the modal) -->
                        <div v-if="showDeleteConfirm" ref="deletePanel" class="border-t-2 border-red-300 bg-red-50 rounded-lg p-5">
                            <h3 class="text-lg font-bold text-red-800 mb-3">🗑️ Delete Session</h3>
                            <p class="text-sm text-red-700 mb-4">
                                Select what to remove for session
                                <strong>{{ sessionDetails && sessionDetails.session.session_date }}</strong>.
                                Deleted files <strong>cannot be recovered</strong>.
                            </p>

                            <!-- Scope Selection -->
                            <div class="mb-4 space-y-2">
                                <label class="text-sm font-semibold text-gray-700">What to delete:</label>
                                <div class="space-y-1 pl-2">
                                    <label class="flex items-center space-x-2 cursor-pointer">
                                        <input type="radio" v-model="deleteScope" value="all" class="text-red-600">
                                        <span class="text-sm">Everything — all light &amp; calibration files</span>
                                    </label>
                                    <label class="flex items-center space-x-2 cursor-pointer">
                                        <input type="radio" v-model="deleteScope" value="lights" class="text-red-600">
                                        <span class="text-sm">Light frames</span>
                                    </label>
                                    <label class="flex items-center space-x-2 cursor-pointer">
                                        <input type="radio" v-model="deleteScope" value="darks" class="text-red-600">
                                        <span class="text-sm">Dark frames</span>
                                    </label>
                                    <label class="flex items-center space-x-2 cursor-pointer">
                                        <input type="radio" v-model="deleteScope" value="flats" class="text-red-600">
                                        <span class="text-sm">Flat frames</span>
                                    </label>
                                    <label class="flex items-center space-x-2 cursor-pointer">
                                        <input type="radio" v-model="deleteScope" value="bias" class="text-red-600">
                                        <span class="text-sm">Bias frames</span>
                                    </label>
                                    <label class="flex items-center space-x-2 cursor-pointer">
                                        <input type="radio" v-model="deleteScope" value="db_only" class="text-red-600">
                                        <span class="text-sm">Remove database records only — leave files on disk</span>
                                    </label>
                                </div>
                            </div>

                            <!-- Object Filter (only shown when lights are included) -->
                            <div v-if="deleteScope === 'lights' || deleteScope === 'all'" class="mb-4">
                                <label class="text-sm font-semibold text-gray-700 block mb-1">
                                    Limit to specific targets
                                    <span class="font-normal text-gray-500">(leave all unchecked to include every target)</span>:
                                </label>
                                <div v-if="sessionObjects.length === 0" class="text-sm text-gray-500 pl-2 italic">
                                    No light frame targets in this session.
                                </div>
                                <div v-else class="pl-2 grid grid-cols-2 gap-1">
                                    <label v-for="obj in sessionObjects" :key="obj.name"
                                           class="flex items-center space-x-2 cursor-pointer">
                                        <input type="checkbox" :value="obj.name"
                                               v-model="deleteTargetObjects"
                                               class="text-red-600">
                                        <span class="text-sm">{{ obj.name }}</span>
                                    </label>
                                </div>
                            </div>

                            <!-- Confirmation Checkbox -->
                            <label class="flex items-center space-x-2 cursor-pointer mb-4">
                                <input type="checkbox" v-model="deleteConfirmed" class="text-red-600">
                                <span class="text-sm font-semibold text-red-700">
                                    I understand this action is permanent and cannot be undone.
                                </span>
                            </label>

                            <!-- Delete Result Message -->
                            <div v-if="deleteResultMsg"
                                 :class="deleteResultMsg.ok ? 'bg-green-100 text-green-800 border-green-300' : 'bg-red-100 text-red-800 border-red-300'"
                                 class="rounded border p-3 mb-3 text-sm">
                                {{ deleteResultMsg.text }}
                            </div>

                            <!-- Buttons -->
                            <div class="flex space-x-3">
                                <button @click="executeDelete"
                                        :disabled="!deleteConfirmed || deleteInProgress"
                                        class="btn btn-red text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                                    <span v-if="deleteInProgress">Deleting…</span>
                                    <span v-else>Confirm Delete</span>
                                </button>
                                <button @click="cancelDelete" class="btn btn-gray text-sm">
                                    Cancel
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Modal Footer with Navigation -->
                <div class="bg-gray-50 p-4 border-t border-gray-200">
                    <div class="flex flex-wrap gap-2 justify-between items-center">
                        <!-- Navigation Buttons -->
                        <div class="flex flex-wrap gap-2">
                            <button data-dialog-prev @click="navigateToPrevSession"
                                    :disabled="!hasPreviousSession"
                                    :class="hasPreviousSession ? 'btn btn-blue' : 'btn btn-gray cursor-not-allowed'"
                                    class="text-sm">
                                ← Previous Session
                            </button>
                            <button data-dialog-next @click="navigateToNextSession"
                                    :disabled="!hasNextSession"
                                    :class="hasNextSession ? 'btn btn-blue' : 'btn btn-gray cursor-not-allowed'"
                                    class="text-sm">
                                Next Session →
                            </button>
                        </div>

                        <!-- Action Buttons -->
                        <div class="flex flex-wrap gap-2">
                            <button @click="toggleDeleteConfirm"
                                    v-if="!showDeleteConfirm && sessionDetails"
                                    class="btn btn-red text-sm">
                                🗑️ Delete Session
                            </button>
                            <button @click="closeSessionDetails" class="btn btn-gray text-sm">Close</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,        

    data() {
        return {
            NEW_DATA,
            lightsUse,
            showDetailModal: false,
            loadingDetails: false,
            detailsError: null,
            sessionDetails: null,
            sky: {},  // target -> its solved frame
            quality: null,  // of the light frames, by target
            selectedSessionId: null,
            allSessionIds: [],
            currentSessionIndex: -1,
            // Processing sets data
            processingSessions: null,
            processingSessionsLoading: false,
            // S3 Backup status
            isBackedUp: false,
            loadingBackupStatus: false,
            backingUp: false,
            s3BackupEnabled: null,
            s3BackupError: false,
            backupInProgress: false,
            backupTaskId: null,
            backupStatusPollInterval: null,
            // Delete session
            showDeleteConfirm: false,
            deleteScope: 'all',
            deleteTargetObjects: [],
            deleteConfirmed: false,
            deleteInProgress: false,
            deleteResultMsg: null
        };
    },

    components: {
        'starfield-background': StarfieldBackground,
        'dash-picture': DashPicture,
        'sky-picture': SkyPicture,
        'frame-quality': FrameQuality,
        'session-sky': SessionSky
    },
    
    computed: {
        hasPreviousSession() {
            return this.currentSessionIndex > 0;
        },
        hasNextSession() {
            return this.currentSessionIndex < this.allSessionIds.length - 1;
        },
        sessionObjects() {
            if (!this.sessionDetails || !this.sessionDetails.summary) return [];
            return this.sessionDetails.summary.objects || [];
        }
    },
    
    methods: {
        async viewSessionDetails(sessionId, allSessionIds = []) {
            this.showDetailModal = true;
            this.loadingDetails = true;
            this.detailsError = null;
            this.sessionDetails = null;
            this.selectedSessionId = sessionId;
            this.allSessionIds = allSessionIds;
            this.currentSessionIndex = allSessionIds.indexOf(sessionId);
            
            // Reset backup state for the new session
            this.backupInProgress = false;
            this.isBackedUp = false;
            this.backupTaskId = null;
            this.stopBackupStatusPolling();
            
            try {
                const response = await fetch(`/api/imaging-sessions/${sessionId}/details`);
                
                if (!response.ok) {
                    throw new Error(`Failed to load session details: ${response.statusText}`);
                }
                
                const details = await response.json();
                let sky = {};
                this.quality = null;
                ApiService.quality.ofImagingSession(sessionId)
                    .then(({ data }) => { if (this.selectedSessionId === sessionId) this.quality = data; })
                    .catch(error => console.error('Error loading the quality of the frames (non-fatal):', error));
                try {
                    sky = (await ApiService.imagingSessions.getSky(sessionId)).data;
                } catch (skyError) {
                    console.error('Error loading the solved frames (non-fatal):', skyError);
                }
                // The next session may have been opened meanwhile
                if (this.selectedSessionId !== sessionId) return;
                this.sky = sky;
                this.sessionDetails = details;
                
                // Load processing sets that use files from this imaging session
                // Don't let this fail the whole modal if it errors
                try {
                    await this.loadProcessingSessions(sessionId);
                } catch (psError) {
                    console.error('Error loading processing sets (non-fatal):', psError);
                    this.processingSessions = [];
                }
                
                // NEW: Check S3 backup status
                await this.checkBackupStatus(sessionId);
                
            } catch (error) {
                console.error('Error loading session details:', error);
                this.detailsError = error.message || 'Failed to load session details';
            } finally {
                if (this.selectedSessionId === sessionId) this.loadingDetails = false;
            }
        },
        
        // NEW: Check S3 backup status
        async checkBackupStatus(sessionId) {
            this.loadingBackupStatus = true;
            this.s3BackupError = false;
            try {
                // First check if S3 backup service is running
                const statusResponse = await fetch(`/s3-backup/api/status`);
                if (!statusResponse.ok) {
                    this.s3BackupEnabled = false;
                    this.loadingBackupStatus = false;
                    return;
                }
                
                const statusData = await statusResponse.json();
                this.s3BackupEnabled = statusData.enabled || false;
                
                if (!this.s3BackupEnabled) {
                    this.loadingBackupStatus = false;
                    return;
                }
                
                // Check if there's an active backup task for this session
                const taskStatusResponse = await fetch(`/s3-backup/api/backup/session/${sessionId}/status`);
                if (taskStatusResponse.ok) {
                    const taskStatus = await taskStatusResponse.json();
                    if (taskStatus.has_active_task) {
                        // Set status based on task state
                        if (taskStatus.status === 'running') {
                            this.backupInProgress = true;
                            this.isBackedUp = false;  // <-- IMPORTANT: Not backed up yet!
                            this.startBackupStatusPolling(sessionId);
                        } else if (taskStatus.status === 'complete') {
                            this.backupInProgress = false;
                            this.isBackedUp = true;  // <-- Only set true when complete
                        } else if (taskStatus.status === 'error') {
                            this.backupInProgress = false;
                            this.isBackedUp = false;
                        }
                        
                        this.backupTaskId = taskStatus.task_id;
                        this.loadingBackupStatus = false;
                        return;  // Don't check database - we have fresh task info
                    }
                }
                
                // Check if already backed up (in database)
                const sessionsResponse = await fetch(`/s3-backup/api/sessions?limit=1000`);
                if (sessionsResponse.ok) {
                    const sessions = await sessionsResponse.json();
                    const session = sessions.find(s => s.session_id === sessionId);
                    this.isBackedUp = session ? session.backed_up : false;
                } else {
                    this.s3BackupError = true;
                }
            } catch (error) {
                console.error('Error checking backup status:', error);
                this.s3BackupError = true;
            } finally {
                this.loadingBackupStatus = false;
            }
        },
        
        // NEW: Backup session to S3
        async backupSession() {
            if (this.backingUp || this.isBackedUp || this.backupInProgress) return;
            
            this.backingUp = true;
            try {
                const response = await fetch(`/s3-backup/api/backup/session/${this.selectedSessionId}`, {
                    method: 'POST'
                });
                
                const data = await response.json();
                
                if (response.ok) {
                    if (data.in_progress) {
                        // Backup started
                        this.backupInProgress = true;
                        this.backupTaskId = data.task_id;
                        this.startBackupStatusPolling(this.selectedSessionId);
                        console.log('Backup started:', data.message);
                    } else if (data.already_backed_up) {
                        this.isBackedUp = true;
                        console.log('Already backed up');
                    }
                } else {
                    throw new Error(data.detail || 'Backup failed');
                }
            } catch (error) {
                console.error('Error backing up session:', error);
                alert('Failed to backup session: ' + error.message);
            } finally {
                this.backingUp = false;
            }
        },

        startBackupStatusPolling(sessionId) {
            // Clear any existing poll
            if (this.backupStatusPollInterval) {
                clearInterval(this.backupStatusPollInterval);
            }
            
            // Poll every 2 seconds
            this.backupStatusPollInterval = setInterval(async () => {
                try {
                    const response = await fetch(`/s3-backup/api/backup/session/${sessionId}/status`);
                    if (response.ok) {
                        const status = await response.json();
                        
                        if (!status.has_active_task || status.status !== 'running') {
                            // Backup finished
                            this.backupInProgress = false;
                            
                            if (status.status === 'complete') {
                                this.isBackedUp = true;
                                console.log('Backup completed successfully');
                            } else if (status.status === 'error') {
                                console.error('Backup failed:', status.error);
                                alert(`Backup failed: ${status.error}`);
                            }
                            
                            // Stop polling
                            clearInterval(this.backupStatusPollInterval);
                            this.backupStatusPollInterval = null;
                        }
                    }
                } catch (error) {
                    console.error('Error polling backup status:', error);
                }
            }, 2000);
        },

        stopBackupStatusPolling() {
            if (this.backupStatusPollInterval) {
                clearInterval(this.backupStatusPollInterval);
                this.backupStatusPollInterval = null;
            }
        },
        
        // Load processing sets
        async loadProcessingSessions(sessionId) {
            this.processingSessionsLoading = true;
            try {
                const response = await fetch(`/api/imaging-sessions/${sessionId}/processing-sessions`);
                if (response.ok) {
                    this.processingSessions = await response.json();
                } else {
                    this.processingSessions = [];
                }
            } catch (error) {
                console.error('Error loading processing sets:', error);
                this.processingSessions = [];
            } finally {
                this.processingSessionsLoading = false;
            }
        },
        
        // Copy session ID to clipboard
        copySessionIdToClipboard() {
            if (!this.selectedSessionId) return;
            
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(this.selectedSessionId).then(() => {
                    this.showCopyFeedback(this.selectedSessionId);
                }).catch(err => {
                    console.error('Clipboard API failed:', err);
                    this.fallbackCopy(this.selectedSessionId);
                });
            } else {
                this.fallbackCopy(this.selectedSessionId);
            }
        },
        
        // Fallback copy method
        fallbackCopy(text) {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            
            try {
                document.execCommand('copy');
                this.showCopyFeedback(text);
            } catch (err) {
                console.error('Fallback copy failed:', err);
                alert('Failed to copy to clipboard. Please copy manually: ' + text);
            } finally {
                document.body.removeChild(textarea);
            }
        },
        
        // Show copy feedback
        showCopyFeedback(originalText) {
            if (event && event.target) {
                const element = event.target;
                const originalBg = element.style.background;
                const originalColor = element.style.color;
                
                element.style.background = '#10b981';
                element.style.color = 'white';
                element.textContent = '✓ Copied!';
                
                setTimeout(() => {
                    element.style.background = originalBg;
                    element.style.color = originalColor;
                    element.textContent = originalText;
                }, 1500);
            }
        },
        
        // View processing set
        async viewProcessingSession(sessionId) {
            const app = this.$root;
            
            try {
                // Get all processing set IDs for navigation
                const response = await fetch('/api/processing-sessions/ids');
                const data = await response.json();
                const allSessionIds = data.session_ids || [];
                
                // Close this modal first
                this.closeSessionDetails();
                
                // Small delay to ensure modal is closed
                setTimeout(() => {
                    if (app.$refs.processingDetailsModal) {
                        app.$refs.processingDetailsModal.viewProcessingSession(sessionId, allSessionIds);
                    }
                }, 100);
                
            } catch (error) {
                console.error('Error opening processing set modal:', error);
                alert('Failed to open processing set details');
            }
        },
        
        // Format status badge
        getStatusBadgeClass(status) {
            const classes = {
                'not_started': 'bg-gray-100 text-gray-700',
                'in_progress': 'bg-blue-100 text-blue-700',
                'complete': 'bg-green-100 text-green-700'
            };
            return classes[status] || 'bg-gray-100 text-gray-700';
        },
        
        // Format status text
        formatStatus(status) {
            const labels = {
                'not_started': 'Not Started',
                'in_progress': 'In Progress',
                'complete': 'Complete'
            };
            return labels[status] || status;
        },
        
        toggleDeleteConfirm() {
            this.showDeleteConfirm = true;
            this.deleteScope = 'all';
            this.deleteTargetObjects = [];
            this.deleteConfirmed = false;
            this.deleteResultMsg = null;
            this.$nextTick(() => {
                if (this.$refs.deletePanel) {
                    this.$refs.deletePanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            });
        },

        cancelDelete() {
            this.showDeleteConfirm = false;
            this.deleteResultMsg = null;
            this.deleteConfirmed = false;
        },

        async executeDelete() {
            if (!this.deleteConfirmed || this.deleteInProgress) return;

            this.deleteInProgress = true;
            this.deleteResultMsg = null;

            try {
                const params = new URLSearchParams({ scope: this.deleteScope });
                if (
                    (this.deleteScope === 'lights' || this.deleteScope === 'all') &&
                    this.deleteTargetObjects.length > 0
                ) {
                    params.set('target_objects', this.deleteTargetObjects.join(','));
                }

                const response = await fetch(
                    `/api/imaging-sessions/${this.selectedSessionId}?${params}`,
                    { method: 'DELETE' }
                );

                const data = await response.json();

                if (!response.ok) {
                    throw new Error(data.detail || 'Delete failed');
                }

                const parts = [];
                if (data.files_removed_from_disk > 0)
                    parts.push(`${data.files_removed_from_disk} file(s) deleted from disk`);
                if (data.files_removed_from_db > 0)
                    parts.push(`${data.files_removed_from_db} record(s) removed from database`);
                if (data.failed_deletes && data.failed_deletes.length > 0)
                    parts.push(`${data.failed_deletes.length} file(s) could not be deleted`);

                this.deleteResultMsg = {
                    ok: true,
                    text: parts.length > 0 ? parts.join('; ') + '.' : 'Done.'
                };

                // Refresh the session list in the background
                if (this.$root && this.$root.loadImagingSessions) {
                    this.$root.loadImagingSessions();
                }

                // If the session record itself was deleted, close the modal
                if (data.session_deleted) {
                    setTimeout(() => this.closeSessionDetails(), 1200);
                } else {
                    // Reload details to reflect remaining files
                    setTimeout(() => {
                        this.cancelDelete();
                        this.viewSessionDetails(this.selectedSessionId, this.allSessionIds);
                    }, 1200);
                }

            } catch (error) {
                console.error('Delete error:', error);
                this.deleteResultMsg = { ok: false, text: 'Error: ' + error.message };
            } finally {
                this.deleteInProgress = false;
            }
        },

        closeSessionDetails() {
            this.showDetailModal = false;
            this.sessionDetails = null;
            this.selectedSessionId = null;
            this.processingSessions = null;
            this.processingSessionsLoading = false;

            // Stop backup status polling
            this.stopBackupStatusPolling();

            // Reset S3 backup status
            this.isBackedUp = false;
            this.loadingBackupStatus = false;
            this.backingUp = false;
            this.backupInProgress = false;
            this.backupTaskId = null;
            this.s3BackupEnabled = null;
            this.s3BackupError = false;

            // Reset delete state
            this.showDeleteConfirm = false;
            this.deleteConfirmed = false;
            this.deleteResultMsg = null;
        },

        openMarkdownEditor() {
            if (this.selectedSessionId) {
                window.open(`/imaging-editor?session_id=${this.selectedSessionId}&session_name=${encodeURIComponent(this.selectedSessionId)}`, '_blank');
            }
        },
        
        viewSessionFiles() {
            if (this.selectedSessionId) {
                this.closeSessionDetails();
                this.$root.activeTab = 'files';
                this.$root.searchFilters.imaging_session_id = this.selectedSessionId;
                this.$root.loadFiles();
            }
        },
        
        async navigateToPrevSession() {
            if (this.hasPreviousSession) {
                this.loadingDetails = true;
                const prevSessionId = this.allSessionIds[this.currentSessionIndex - 1];
                await this.viewSessionDetails(prevSessionId, this.allSessionIds);
            }
        },

        async navigateToNextSession() {
            if (this.hasNextSession) {
                this.loadingDetails = true;
                const nextSessionId = this.allSessionIds[this.currentSessionIndex + 1];
                await this.viewSessionDetails(nextSessionId, this.allSessionIds);
            }
        },
        
        async addObjectToNewSession(obj) {
            const fileIds = await this.getObjectFileIds(obj.name);
            if (fileIds.length === 0) {
                alert('No files found for this object');
                return;
            }
            
            this.$root.selectedFiles = fileIds;
            this.$root.$refs.processingModals.newSessionFromFiles = { 
                name: obj.name, 
                notes: '' 
            };
            this.$root.$refs.processingModals.showAddToNewModal = true;
        },

        async addObjectToExistingSession(obj) {
            const fileIds = await this.getObjectFileIds(obj.name);
            if (fileIds.length === 0) {
                alert('No files found for this object');
                return;
            }
            
            this.$root.selectedFiles = fileIds;
            await this.$root.$refs.processingModals.loadExistingSessions();
            this.$root.$refs.processingModals.selectedExistingSession = '';
            this.$root.$refs.processingModals.showAddToExistingSessionModal = true;
        },
        
        async getObjectFileIds(objectName) {
            try {
                const params = new URLSearchParams({
                    imaging_session_id: this.selectedSessionId,
                    objects: objectName,
                    frame_types: 'LIGHT'
                });
                
                const response = await fetch(`/api/files/ids?${params}`);
                if (response.ok) {
                    const data = await response.json();
                    return data.file_ids || [];
                }
            } catch (error) {
                console.error('Error fetching object file IDs:', error);
            }
            return [];
        },

        getTotalObjectTime(obj) {
            let totalSeconds = 0;
            if (obj.filters) {
                obj.filters.forEach(filter => {
                    totalSeconds += filter.total_exposure || 0;
                });
            }
            return this.formatExposureTime(totalSeconds);
        },
        
        getTotalImagingTime() {
            if (!this.sessionDetails || !this.sessionDetails.summary) return '0h 0m';
            
            const totalSeconds = this.sessionDetails.summary.total_exposure || 0;
            return this.formatExposureTime(totalSeconds);
        },
        
        formatExposureTime(seconds) {
            if (!seconds) return '0m';
            
            const hours = Math.floor(seconds / 3600);
            const minutes = Math.floor((seconds % 3600) / 60);
            
            if (hours > 0) {
                return `${hours}h ${minutes}m`;
            }
            return `${minutes}m`;
        }
    },

};
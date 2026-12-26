/**
 * Dashboard Tab Component
 */

const DashboardTab = {
    template: `
        <div class="space-y-6">
            <!-- New sessions and backup health -->
            <div class="grid grid-cols-1 lg:grid-cols-4 gap-6">
                <div class="bg-white rounded-lg shadow-md p-6 lg:col-span-3 min-w-0">
                    <h2 class="text-xl font-bold text-gray-800 mb-4">New Imaging Sessions</h2>
                    <div class="overflow-x-auto">
                        <table class="w-full text-right text-sm sm:text-base whitespace-nowrap">
                            <thead>
                                <tr class="text-xs font-semibold text-gray-500 border-b border-gray-200">
                                    <th scope="col" class="pb-2 text-left">Period</th>
                                    <th scope="col" class="pb-2 px-1 sm:px-3">Sessions</th>
                                    <th scope="col" class="pb-2 px-1 sm:px-3">Frames</th>
                                    <th scope="col" class="pb-2 px-1 sm:px-3">Integration</th>
                                    <th scope="col" class="hidden sm:table-cell pb-2 pl-3">File size</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-gray-100">
                                <tr v-for="period in newSessions" :key="period.label" class="align-top font-semibold text-gray-800">
                                    <th scope="row" class="py-2 text-left text-xs sm:text-sm font-semibold whitespace-normal sm:whitespace-nowrap" :class="period.color">{{ period.label }}</th>
                                    <td class="py-2 px-1 sm:px-3">{{ period.sessions.toLocaleString() }}</td>
                                    <td class="py-2 px-1 sm:px-3">
                                        {{ (period.frames.total || 0).toLocaleString() }}
                                        <span class="hidden sm:block text-xs font-normal text-gray-500">L {{ period.frames.light || 0 }} · D {{ period.frames.dark || 0 }} · F {{ period.frames.flat || 0 }} · B {{ period.frames.bias || 0 }}</span>
                                    </td>
                                    <td class="py-2 px-1 sm:px-3">
                                        {{ period.integration }}
                                        <span class="block sm:hidden text-xs font-normal text-gray-500">{{ period.size }} GB</span>
                                    </td>
                                    <td class="hidden sm:table-cell py-2 pl-3">{{ period.size }} GB</td>
                                </tr>
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- Backup Health Card - Clickable -->
                <div class="bg-white rounded-lg shadow-md p-6 cursor-pointer hover:shadow-lg transition min-w-0" @click="goToBackups" data-backup-health>
                    <div class="flex justify-between items-center mb-2">
                        <h2 class="text-xl font-bold text-gray-800">Backup Health</h2>
                        <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
                        </svg>
                    </div>
                    <p class="text-sm font-semibold mb-3" :class="backupSummary.color">{{ backupSummary.text }}</p>
                    <ul class="space-y-3 text-sm">
                        <li v-for="check in backupChecks" :key="check.name" class="flex">
                            <span class="font-bold w-5 flex-shrink-0" :class="check.ok ? 'text-green-600' : check.ok === false ? 'text-yellow-600' : 'text-gray-400'">{{ check.ok ? '✓' : check.ok === false ? '⚠' : '–' }}</span>
                            <span class="min-w-0">
                                <span class="block text-gray-800">{{ check.text }}</span>
                                <span v-if="check.detail" class="block text-xs text-gray-500 break-words">{{ check.detail }}</span>
                            </span>
                        </li>
                    </ul>
                </div>
            </div>

            <!-- Statistics - Four Column Layout -->
            <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
                <!-- Files Card - Clickable -->
                <div class="bg-white rounded-lg shadow-md p-6 cursor-pointer hover:shadow-lg transition" @click="goToFiles">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold text-gray-800">Files</h2>
                        <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
                        </svg>
                    </div>
                    <div class="space-y-3">
                        <div class="border-l-4 border-blue-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Total Files</h3>
                            <p class="text-2xl font-bold text-blue-600">{{ (stats.total_files || 0).toLocaleString() }}</p>
                            <p class="text-xs text-gray-500 mt-1">{{ ((stats.validation && stats.validation.registered) || 0).toLocaleString() }} registered in library</p>
                        </div>
                        <div class="border-l-4 border-green-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Ready</h3>
                            <p class="text-2xl font-bold text-green-600">{{ ((stats.validation && stats.validation.auto_migrate) || 0).toLocaleString() }}</p>
                            <p class="text-xs text-gray-500 mt-1">In quarantine, ≥95 points</p>
                        </div>
                        <div class="border-l-4 border-yellow-500 pl-4 h-20" @click.stop="goToOperations" title="Open the review queue">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Needs Review</h3>
                            <p class="text-2xl font-bold text-yellow-600">{{ ((stats.validation && stats.validation.needs_review) || 0).toLocaleString() }}</p>
                            <p class="text-xs text-gray-500 mt-1">{{ needsReviewBreakdown }}</p>
                        </div>
                    </div>
                </div>

                <!-- Imaging Sessions Card - Clickable -->
                <div class="bg-white rounded-lg shadow-md p-6 cursor-pointer hover:shadow-lg transition" @click="goToImagingSessions">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold text-gray-800">Imaging Sessions</h2>
                        <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
                        </svg>
                    </div>
                    <div class="space-y-3">
                        <div class="border-l-4 border-blue-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Total Sessions</h3>
                            <p class="text-2xl font-bold text-blue-600">{{ (stats.imaging_sessions && stats.imaging_sessions.total) || 0 }}</p>
                            <p class="text-xs text-gray-500 mt-1">Observation nights</p>
                        </div>
                        <div class="border-l-4 border-purple-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Unique Cameras</h3>
                            <p class="text-2xl font-bold text-purple-600">{{ (stats.imaging_sessions && stats.imaging_sessions.unique_cameras) || 0 }}</p>
                            <p class="text-xs text-gray-500 mt-1">Used in sessions</p>
                        </div>
                        <div class="border-l-4 border-indigo-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Unique Telescopes</h3>
                            <p class="text-2xl font-bold text-indigo-600">{{ (stats.imaging_sessions && stats.imaging_sessions.unique_telescopes) || 0 }}</p>
                            <p class="text-xs text-gray-500 mt-1">Used in sessions</p>
                        </div>
                    </div>
                </div>

                <!-- Processing Sessions Card - Clickable -->
                <div class="bg-white rounded-lg shadow-md p-6 cursor-pointer hover:shadow-lg transition" @click="goToProcessingSessions">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold text-gray-800">Processing Sessions</h2>
                        <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
                        </svg>
                    </div>
                    <div class="space-y-3">
                        <div class="border-l-4 border-blue-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Total Sessions</h3>
                            <p class="text-2xl font-bold text-blue-600">{{ (stats.processing_sessions && stats.processing_sessions.total) || 0 }}</p>
                            <p class="text-xs text-gray-500 mt-1">&nbsp;</p>
                        </div>
                        <div class="border-l-4 border-yellow-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">In Progress</h3>
                            <p class="text-2xl font-bold text-yellow-600">{{ (stats.processing_sessions && stats.processing_sessions.in_progress) || 0 }}</p>
                            <p class="text-xs text-gray-500 mt-1">&nbsp;</p>
                        </div>
                        <div class="border-l-4 border-green-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Active Sessions</h3>
                            <p class="text-2xl font-bold text-green-600">{{ (stats.processing_sessions && stats.processing_sessions.active) || 0 }}</p>
                            <p class="text-xs text-gray-500 mt-1">Not started or in progress</p>
                        </div>
                    </div>
                </div>

                <!-- File Management Card - Clickable -->
                <div class="bg-white rounded-lg shadow-md p-6 cursor-pointer hover:shadow-lg transition" @click="goToOperations">
                    <div class="flex justify-between items-center mb-4">
                        <h2 class="text-xl font-bold text-gray-800">File Management</h2>
                        <svg class="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
                        </svg>
                    </div>
                    <div class="space-y-3">
                        <div class="border-l-4 border-orange-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Quarantine</h3>
                            <p class="text-2xl font-bold text-orange-600">{{ (stats.quarantine_files || 0).toLocaleString() }}</p>
                            <p class="text-xs text-gray-500 mt-1">Awaiting processing</p>
                        </div>
                        <div class="border-l-4 border-purple-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Staged</h3>
                            <p class="text-2xl font-bold text-purple-600">{{ (stats.staged_files || 0).toLocaleString() }}</p>
                            <p class="text-xs text-gray-500 mt-1">In processing sessions</p>
                        </div>
                        <div class="border-l-4 border-red-500 pl-4 h-20">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Needs Attention</h3>
                            <p class="text-2xl font-bold text-red-600">{{ cleanupTotal }}</p>
                            <p class="text-xs text-gray-500 mt-1">Duplicates, bad, missing</p>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Frame Type Distribution -->
            <div class="bg-white rounded-lg shadow-md p-6">
                <h2 class="text-xl font-bold text-gray-800 mb-4">Frame Type Distribution</h2>
                <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div class="text-center p-4 bg-blue-50 rounded-lg">
                        <p class="text-sm font-semibold text-gray-600 mb-1">LIGHT</p>
                        <p class="text-2xl font-bold text-blue-600">{{ ((stats.by_frame_type && stats.by_frame_type.LIGHT) || 0).toLocaleString() }}</p>
                    </div>
                    <div class="text-center p-4 bg-gray-50 rounded-lg">
                        <p class="text-sm font-semibold text-gray-600 mb-1">DARK</p>
                        <p class="text-2xl font-bold text-gray-600">{{ ((stats.by_frame_type && stats.by_frame_type.DARK) || 0).toLocaleString() }}</p>
                    </div>
                    <div class="text-center p-4 bg-green-50 rounded-lg">
                        <p class="text-sm font-semibold text-gray-600 mb-1">FLAT</p>
                        <p class="text-2xl font-bold text-green-600">{{ ((stats.by_frame_type && stats.by_frame_type.FLAT) || 0).toLocaleString() }}</p>
                    </div>
                    <div class="text-center p-4 bg-purple-50 rounded-lg">
                        <p class="text-sm font-semibold text-gray-600 mb-1">BIAS</p>
                        <p class="text-2xl font-bold text-purple-600">{{ ((stats.by_frame_type && stats.by_frame_type.BIAS) || 0).toLocaleString() }}</p>
                    </div>
                </div>
            </div>

            <!-- Cleanup Information -->
            <div v-if="cleanupTotal > 0" class="bg-yellow-50 border border-yellow-200 rounded-lg p-6">
                <h2 class="text-xl font-bold text-yellow-800 mb-4">⚠️ Items Needing Attention</h2>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div v-if="(stats.cleanup && stats.cleanup.duplicates) > 0" class="text-center">
                        <p class="text-3xl font-bold text-yellow-600">{{ stats.cleanup.duplicates }}</p>
                        <p class="text-sm text-gray-600">Duplicate Files</p>
                    </div>
                    <div v-if="(stats.cleanup && stats.cleanup.bad_files) > 0" class="text-center">
                        <p class="text-3xl font-bold text-red-600">{{ stats.cleanup.bad_files }}</p>
                        <p class="text-sm text-gray-600">Bad Files</p>
                    </div>
                    <div v-if="(stats.cleanup && stats.cleanup.missing_files) > 0" class="text-center">
                        <p class="text-3xl font-bold text-orange-600">{{ stats.cleanup.missing_files }}</p>
                        <p class="text-sm text-gray-600">Missing Files</p>
                    </div>
                </div>
            </div>

            <!-- Integration Time Summary -->
            <div class="bg-white rounded-lg shadow-md p-6">
                <h2 class="text-xl font-bold text-gray-800 mb-4">Integration Time Summary (LIGHT Frames)</h2>

                <!-- Total Integration Time -->
                <div class="mb-6 p-4 bg-blue-50 rounded-lg">
                    <h3 class="text-lg font-semibold text-gray-700 mb-2">Total Integration Time</h3>
                    <p class="text-3xl font-bold text-blue-600">{{ integrationTimeTotal }}</p>
                </div>

                <!-- By Year, Telescope, Camera - Bar Charts -->
                <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <!-- By Year -->
                    <div>
                        <div v-if="integrationTimeCharts.by_year" v-html="integrationTimeCharts.by_year"></div>
                        <div v-else class="text-gray-500 text-sm italic">No data</div>
                    </div>

                    <!-- By Telescope -->
                    <div>
                        <div v-if="integrationTimeCharts.by_telescope" v-html="integrationTimeCharts.by_telescope"></div>
                        <div v-else class="text-gray-500 text-sm italic">No data</div>
                    </div>

                    <!-- By Camera -->
                    <div>
                        <div v-if="integrationTimeCharts.by_camera" v-html="integrationTimeCharts.by_camera"></div>
                        <div v-else class="text-gray-500 text-sm italic">No data</div>
                    </div>
                </div>
            </div>

            <!-- Object Count Summary -->
            <div class="bg-white rounded-lg shadow-md p-6">
                <h2 class="text-xl font-bold text-gray-800 mb-4">Object Count Summary (LIGHT Frames)</h2>

                <!-- Total Objects -->
                <div class="mb-6 p-4 bg-purple-50 rounded-lg">
                    <h3 class="text-lg font-semibold text-gray-700 mb-2">Total Unique Objects</h3>
                    <p class="text-3xl font-bold text-purple-600">{{ objectCountTotal }}</p>
                </div>

                <!-- By Year, Telescope, Camera - Bar Charts -->
                <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <!-- By Year -->
                    <div>
                        <div v-if="objectCountCharts.by_year" v-html="objectCountCharts.by_year"></div>
                        <div v-else class="text-gray-500 text-sm italic">No data</div>
                    </div>

                    <!-- By Telescope -->
                    <div>
                        <div v-if="objectCountCharts.by_telescope" v-html="objectCountCharts.by_telescope"></div>
                        <div v-else class="text-gray-500 text-sm italic">No data</div>
                    </div>

                    <!-- By Camera -->
                    <div>
                        <div v-if="objectCountCharts.by_camera" v-html="objectCountCharts.by_camera"></div>
                        <div v-else class="text-gray-500 text-sm italic">No data</div>
                    </div>
                </div>
            </div>

            <!-- Disk Space Utilization -->
            <div class="bg-white rounded-lg shadow-md p-6">
                <h2 class="text-xl font-bold text-gray-800 mb-4">Disk Space Utilization</h2>

                <!-- Overall Disk Usage -->
                <div class="mb-6 p-4 bg-gradient-to-r from-blue-50 to-purple-50 rounded-lg">
                    <div class="grid grid-cols-1 md:grid-cols-4 gap-4">
                        <div class="text-center">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Total Space</h3>
                            <p class="text-2xl font-bold text-gray-700">{{ diskSpaceTotal }} GB</p>
                        </div>
                        <div class="text-center">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Used</h3>
                            <p class="text-2xl font-bold text-orange-600">{{ diskSpaceUsed }} GB</p>
                            <p class="text-xs text-gray-500">{{ diskSpaceUsedPercent }}%</p>
                        </div>
                        <div class="text-center">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Free</h3>
                            <p class="text-2xl font-bold text-green-600">{{ diskSpaceFree }} GB</p>
                        </div>
                        <div class="text-center">
                            <h3 class="text-sm font-semibold text-gray-600 mb-1">Cataloged Files</h3>
                            <p class="text-2xl font-bold text-blue-600">{{ catalogedFilesSize }} GB</p>
                        </div>
                    </div>
                </div>

                <!-- Space by Category - Totals -->
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
                    <div class="flex justify-between items-center p-4 bg-gradient-to-r from-blue-100 to-blue-50 rounded-lg border-2 border-blue-200">
                        <span class="font-bold text-gray-800">Raw FITS Total</span>
                        <span class="text-2xl font-bold text-blue-700">{{ catalogedFilesSize }} GB</span>
                    </div>
                    <div class="flex justify-between items-center p-4 bg-gradient-to-r from-orange-100 to-orange-50 rounded-lg border-2 border-orange-200">
                        <span class="font-bold text-gray-800">Processed Total</span>
                        <span class="text-2xl font-bold text-orange-700">{{ processedFilesTotal }} GB</span>
                    </div>
                    <div class="flex justify-between items-center p-4 bg-gradient-to-r from-purple-100 to-purple-50 rounded-lg border-2 border-purple-200">
                        <span class="font-bold text-gray-800">Other Data Total</span>
                        <span class="text-2xl font-bold text-purple-700">{{ otherDataTotalMB }} MB</span>
                    </div>
                </div>

                <!-- Space by Category - Details -->
                <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <!-- Raw FITS Files -->
                    <div>
                        <h3 class="text-md font-semibold text-gray-700 mb-3 border-b-2 border-blue-200 pb-2">Raw FITS Files</h3>
                        <div class="space-y-2">
                            <div class="flex justify-between items-center p-2 bg-blue-50 rounded">
                                <span class="font-medium text-gray-700">LIGHT</span>
                                <span class="text-blue-600 font-semibold">{{ diskSpaceLightFrames }} GB</span>
                            </div>
                            <div class="flex justify-between items-center p-2 bg-blue-50 rounded">
                                <span class="font-medium text-gray-700">DARK</span>
                                <span class="text-blue-600 font-semibold">{{ diskSpaceDarkFrames }} GB</span>
                            </div>
                            <div class="flex justify-between items-center p-2 bg-blue-50 rounded">
                                <span class="font-medium text-gray-700">FLAT</span>
                                <span class="text-blue-600 font-semibold">{{ diskSpaceFlatFrames }} GB</span>
                            </div>
                            <div class="flex justify-between items-center p-2 bg-blue-50 rounded">
                                <span class="font-medium text-gray-700">BIAS</span>
                                <span class="text-blue-600 font-semibold">{{ diskSpaceBiasFrames }} GB</span>
                            </div>
                        </div>
                    </div>

                    <!-- Processed Files -->
                    <div>
                        <h3 class="text-md font-semibold text-gray-700 mb-3 border-b-2 border-orange-200 pb-2">Processed Files</h3>
                        <div class="space-y-2">
                            <div class="flex justify-between items-center p-2 bg-orange-50 rounded">
                                <span class="font-medium text-gray-700">Intermediate</span>
                                <span class="text-orange-600 font-semibold">{{ processedFilesIntermediate }} GB</span>
                            </div>
                            <div class="flex justify-between items-center p-2 bg-orange-50 rounded">
                                <span class="font-medium text-gray-700">Final</span>
                                <span class="text-orange-600 font-semibold">{{ processedFilesFinal }} GB</span>
                            </div>
                        </div>
                    </div>

                    <!-- Other Data -->
                    <div>
                        <h3 class="text-md font-semibold text-gray-700 mb-3 border-b-2 border-purple-200 pb-2">Other Data</h3>
                        <div class="space-y-2">
                            <div class="flex justify-between items-center p-2 bg-purple-50 rounded">
                                <span class="font-medium text-gray-700">Imaging Session Notes</span>
                                <span class="text-purple-600 font-semibold">{{ sessionNotesImaging }} KB</span>
                            </div>
                            <div class="flex justify-between items-center p-2 bg-purple-50 rounded">
                                <span class="font-medium text-gray-700">Processing Session Notes</span>
                                <span class="text-purple-600 font-semibold">{{ sessionNotesProcessing }} KB</span>
                            </div>
                            <div class="flex justify-between items-center p-2 bg-purple-50 rounded">
                                <span class="font-medium text-gray-700">Database</span>
                                <span class="text-purple-600 font-semibold">{{ databaseSize }} MB</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `,
    
    data() {
        return {
            operationInProgress: false,
            operationType: '',
            monitoringEnabled: false,
            lastScan: null,
            monitoringPollInterval: null,
            backupHealth: null,
            backupError: ''
        };
    },
    
    computed: {
        stats() {
            return this.$root.stats;
        },
        needsReviewBreakdown() {
            const v = this.stats.validation;
            if (!v || !v.needs_review) return 'Below 95 points or not yet scored';
            const parts = [];
            if (v.review_80_94) parts.push(`${v.review_80_94} at 80–94`);
            if (v.manual_only) parts.push(`${v.manual_only} below 80`);
            if (v.no_score) parts.push(`${v.no_score} not scored`);
            return parts.join(' · ');
        },
        cleanupTotal() {
            if (!this.stats.cleanup) return 0;
            return (this.stats.cleanup.duplicates || 0) +
                   (this.stats.cleanup.bad_files || 0) +
                   (this.stats.cleanup.missing_files || 0);
        },
        lastUpdated() {
            if (!this.stats.last_updated) return 'Never';
            const date = new Date(this.stats.last_updated);
            return date.toLocaleString();
        },

        // Integration Time
        integrationTimeTotal() {
            return this.stats.integration_time?.total?.formatted || '0h 0m 0s';
        },
        integrationTimeByYear() {
            return this.stats.integration_time?.by_year || {};
        },
        integrationTimeByTelescope() {
            return this.stats.integration_time?.by_telescope || {};
        },
        integrationTimeByCamera() {
            return this.stats.integration_time?.by_camera || {};
        },

        // Object Counts
        objectCountTotal() {
            return this.stats.object_counts?.total || 0;
        },
        objectCountByYear() {
            return this.stats.object_counts?.by_year || {};
        },
        objectCountByTelescope() {
            return this.stats.object_counts?.by_telescope || {};
        },
        objectCountByCamera() {
            return this.stats.object_counts?.by_camera || {};
        },

        // Integration Time Charts
        integrationTimeCharts() {
            return this.stats.integration_time?.charts || { by_year: null, by_telescope: null, by_camera: null };
        },

        // Object Count Charts
        objectCountCharts() {
            return this.stats.object_counts?.charts || { by_year: null, by_telescope: null, by_camera: null };
        },

        // New Sessions
        newSessions() {
            const periods = [
                ['Year to Date', 'year_to_date', 'text-green-800'],
                ['Past 30 Days', 'past_30_days', 'text-blue-800'],
                ['Past 7 Days', 'past_7_days', 'text-purple-800'],
                ['Past 24 Hours', 'past_24_hours', 'text-orange-800']
            ];
            return periods.map(([label, key, color]) => {
                const period = this.stats.new_sessions?.[key] || {};
                const time = period.integration_time || {};
                return {
                    label,
                    color,
                    sessions: period.session_count || 0,
                    frames: period.frame_counts || {},
                    integration: `${time.hours || 0}h ${time.minutes || 0}m`,
                    size: period.total_file_size_gb || 0
                };
            });
        },

        // Backup Health
        backupChecks() {
            // Raw, intermediate, final and validation get a line each. The rest
            // share one, unless something is wrong with them.
            const own = ['raw', 'final', 'intermediate', 'validation'];
            const checks = this.backupsOff ? [] : this.backupHealth || [];
            const rest = checks.filter(check => !own.includes(check.name));
            const lines = own.map(name => checks.find(check => check.name === name)).filter(Boolean)
                .concat(rest.filter(check => !check.ok));
            if (rest.some(check => check.ok)) {
                const all = rest.every(check => check.ok);
                lines.push({ name: 'rest', ok: true, text: all ? 'S3, storage rules and space' : 'Other checks passed' });
            }
            return lines;
        },
        backupsOff() {
            return (this.backupHealth || []).some(check => check.off);
        },
        backupSummary() {
            if (this.backupError) return { text: this.backupError, color: 'text-gray-500' };
            if (!this.backupHealth) return { text: 'Checking…', color: 'text-gray-500' };
            if (this.backupsOff) return { text: 'S3 backup is turned off', color: 'text-gray-500' };
            const problems = this.backupHealth.filter(check => check.ok === false).length;
            if (problems) return { text: `${problems} need${problems === 1 ? 's' : ''} attention`, color: 'text-yellow-700' };
            return { text: 'No problems', color: 'text-green-700' };
        },

        // Disk Space
        diskSpaceTotal() {
            return this.stats.disk_space?.disk_usage?.total_gb || 0;
        },
        diskSpaceUsed() {
            return this.stats.disk_space?.disk_usage?.used_gb || 0;
        },
        diskSpaceFree() {
            return this.stats.disk_space?.disk_usage?.free_gb || 0;
        },
        diskSpaceUsedPercent() {
            return this.stats.disk_space?.disk_usage?.used_percent || 0;
        },
        catalogedFilesSize() {
            return this.stats.disk_space?.cataloged_files?.total_gb || 0;
        },
        diskSpaceLightFrames() {
            return this.stats.disk_space?.cataloged_files?.by_frame_type?.LIGHT?.gb || 0;
        },
        diskSpaceDarkFrames() {
            return this.stats.disk_space?.cataloged_files?.by_frame_type?.DARK?.gb || 0;
        },
        diskSpaceFlatFrames() {
            return this.stats.disk_space?.cataloged_files?.by_frame_type?.FLAT?.gb || 0;
        },
        diskSpaceBiasFrames() {
            return this.stats.disk_space?.cataloged_files?.by_frame_type?.BIAS?.gb || 0;
        },
        sessionNotesImaging() {
            return this.stats.disk_space?.session_notes?.imaging_kb || 0;
        },
        sessionNotesProcessing() {
            return this.stats.disk_space?.session_notes?.processing_kb || 0;
        },
        databaseSize() {
            return this.stats.disk_space?.database?.mb || 0;
        },
        processedFilesIntermediate() {
            return this.stats.disk_space?.processed_files?.intermediate_gb || 0;
        },
        processedFilesFinal() {
            return this.stats.disk_space?.processed_files?.final_gb || 0;
        },
        processedFilesTotal() {
            return this.stats.disk_space?.processed_files?.total_gb || 0;
        },
        otherDataTotalMB() {
            // Calculate total: session notes (KB) + database (MB) converted to MB
            const notesKB = (this.sessionNotesImaging || 0) + (this.sessionNotesProcessing || 0);
            const notesMB = notesKB / 1024;
            const dbMB = this.databaseSize || 0;
            const total = notesMB + dbMB;
            // Format to 3 significant digits
            if (total >= 100) return Math.round(total);
            if (total >= 10) return Math.round(total * 10) / 10;
            return Math.round(total * 100) / 100;
        }
    },

    methods: {
        async checkOperationStatus() {
            try {
                const response = await fetch('/api/operations/current');
                const data = await response.json();
                this.operationInProgress = data.current_operation !== null;
                this.operationType = data.current_operation || '';
            } catch (error) {
                console.error('Error checking operation status:', error);
            }
        },
        
        
        formatLastScan(timestamp) {
            if (!timestamp) return 'Never';
            const date = new Date(timestamp);
            const now = new Date();
            const diff = now - date;
            const minutes = Math.floor(diff / 60000);
            
            if (minutes < 1) return 'Just now';
            if (minutes < 60) return `${minutes}m ago`;
            const hours = Math.floor(minutes / 60);
            if (hours < 24) return `${hours}h ago`;
            const days = Math.floor(hours / 24);
            return `${days}d ago`;
        },
        
        async loadBackupHealth() {
            try {
                const response = await fetch('/s3-backup/api/health');
                if (!response.ok) throw new Error(`Status ${response.status}`);
                this.backupHealth = (await response.json()).checks;
                this.backupError = '';
            } catch (error) {
                console.error('Error loading backup health:', error);
                this.backupHealth = null;
                this.backupError = 'Not available';
            }
        },

        goToBackups() {
            window.location.href = '/s3-backup-viewer';
        },

        goToFiles() {
            this.$root.changeTab('files');
        },

        goToOperations() {
            this.$root.changeTab('operations');
        },
        
        goToImagingSessions() {
            this.$root.changeTab('imaging-sessions');
        },
        
        goToProcessingSessions() {
            this.$root.changeTab('processing-sessions');
        }
    },
    
    mounted() {
        this.checkOperationStatus();
        this.loadBackupHealth();
        this.backupHealthInterval = setInterval(() => this.loadBackupHealth(), 5 * 60 * 1000);

        this.statusInterval = setInterval(() => {
            this.checkOperationStatus();
        }, 5000);
    },
    
    beforeUnmount() {
        if (this.statusInterval) {
            clearInterval(this.statusInterval);
        }
        clearInterval(this.backupHealthInterval);
    }
};

window.DashboardTab = DashboardTab;
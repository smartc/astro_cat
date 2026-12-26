/**
 * Configuration Tab Component
 * View and modify system configuration
 */

const ConfigurationTab = {
    data() {
        return {
            config: {
                paths: {},
                file_monitoring: {},
                database: {},
                logging: {}
            },
            originalConfig: null,
            loading: false,
            saving: false,
            hasChanges: false,
            // Monitoring state
            monitoringEnabled: false,
            monitoringStatus: null,
            statusPolling: null,
            // Login
            username: '',
            minPasswordLength: null,
            password: { current: '', new: '', repeat: '' },
            passwordFields: [
                { name: 'current', label: 'Current password' },
                { name: 'new', label: 'New password' },
                { name: 'repeat', label: 'Repeat new password' }
            ],
            passwordMessage: '',
            passwordFailed: false,
            changingPassword: false,
            passkeys: [],
            passkeysSupported: Passkeys.supported(),
            passkeyName: '',
            passkeyMessage: '',
            addingPasskey: false
        };
    },
    
    template: `
        <div class="space-y-6">
            <div class="bg-white rounded-lg shadow p-6">
                <div class="flex justify-between items-center mb-6">
                    <h2 class="text-2xl font-bold">System Configuration</h2>
                    <div class="flex space-x-2">
                        <button 
                            @click="resetChanges" 
                            :disabled="!hasChanges"
                            class="btn btn-gray"
                            :class="{ 'opacity-50': !hasChanges }">
                            Reset Changes
                        </button>
                        <button 
                            @click="saveConfiguration" 
                            :disabled="!hasChanges || saving"
                            class="btn btn-green"
                            :class="{ 'opacity-50': !hasChanges || saving }">
                            {{ saving ? 'Saving...' : 'Save Configuration' }}
                        </button>
                        <button @click="restartServer" class="btn btn-orange ml-2">
                            <svg class="w-5 h-5 mr-2 inline" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>
                            </svg>
                            Restart Server
                        </button>
                    </div>
                </div>

                <div v-if="hasChanges" class="mb-4 p-4 bg-yellow-50 border border-yellow-200 rounded">
                    <p class="text-sm text-yellow-800">
                        ⚠️ You have unsaved changes. Click "Save Configuration" to apply them.
                    </p>
                </div>

                <!-- Paths Section -->
                <div class="mb-8">
                    <h3 class="text-xl font-semibold mb-4 pb-2 border-b">File Paths</h3>
                    <div class="grid grid-cols-1 gap-4">
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Quarantine Directory
                                <span class="text-gray-500 text-xs">(where new files are monitored)</span>
                            </label>
                            <input 
                                v-model="config.paths.quarantine_dir" 
                                @input="markChanged"
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded"
                                placeholder="/path/to/quarantine">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Image Directory
                                <span class="text-gray-500 text-xs">(long-term storage)</span>
                            </label>
                            <input 
                                v-model="config.paths.image_dir" 
                                @input="markChanged"
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded"
                                placeholder="/path/to/images">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Processing Directory
                                <span class="text-gray-500 text-xs">(active processing sessions)</span>
                            </label>
                            <input 
                                v-model="config.paths.processing_dir" 
                                @input="markChanged"
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded"
                                placeholder="/path/to/processing">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Database Path
                                <span class="text-gray-500 text-xs">(SQLite database file)</span>
                            </label>
                            <input 
                                v-model="config.paths.database_path" 
                                @input="markChanged"
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded"
                                placeholder="/path/to/database.db">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Restore Folder
                                <span class="text-gray-500 text-xs">(temporary folder for restore operations)</span>
                            </label>
                            <input 
                                v-model="config.paths.restore_folder" 
                                @input="markChanged"
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded"
                                placeholder="/path/to/restore">
                        </div>
                    </div>
                </div>

                <!-- File Monitoring Section -->
                <div class="mb-8">
                    <h3 class="text-xl font-semibold mb-4 pb-2 border-b">File Monitoring</h3>
                    
                    <!-- Live Monitoring Panel -->
                    <div class="mb-6 p-4 border-2 rounded-lg" :class="monitoringEnabled ? 'border-green-500 bg-green-50' : 'border-gray-300 bg-gray-50'">
                        <div class="flex justify-between items-center mb-4">
                            <div>
                                <h4 class="text-lg font-semibold flex items-center">
                                    <span class="mr-2">📡</span>
                                    Automatic Monitoring
                                    <span v-if="monitoringEnabled" class="ml-3 px-2 py-1 bg-green-600 text-white text-xs rounded">ACTIVE</span>
                                    <span v-else class="ml-3 px-2 py-1 bg-gray-400 text-white text-xs rounded">INACTIVE</span>
                                </h4>
                                <p class="text-sm text-gray-600 mt-1">
                                    Automatically scan quarantine folder and process new files
                                </p>
                            </div>
                            <button 
                                @click="toggleMonitoring" 
                                :disabled="loading"
                                class="btn text-white px-6 py-2"
                                :class="monitoringEnabled ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'">
                                {{ monitoringEnabled ? 'Stop Monitoring' : 'Start Monitoring' }}
                            </button>
                        </div>
                        
                        <div v-if="monitoringStatus" class="mt-4 p-3 bg-white rounded border">
                            <div class="grid grid-cols-2 gap-4 text-sm">
                                <div>
                                    <span class="font-semibold">Last Scan:</span>
                                    {{ monitoringStatus.last_scan ? formatDateTime(monitoringStatus.last_scan) : 'Never' }}
                                </div>
                                <div>
                                    <span class="font-semibold">Files Detected:</span>
                                    {{ monitoringStatus.files_detected || 0 }}
                                </div>
                                <div>
                                    <span class="font-semibold">Scan Interval:</span>
                                    {{ monitoringStatus.interval_minutes || 0 }} minutes
                                </div>
                                <div>
                                    <span class="font-semibold">Next Scan:</span>
                                    {{ nextScanTime }}
                                </div>
                            </div>
                        </div>
                    </div>
                    
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Scan Interval (minutes)
                            </label>
                            <input 
                                v-model.number="config.file_monitoring.scan_interval_minutes" 
                                @input="markChanged"
                                type="number" 
                                min="1"
                                class="w-full px-3 py-2 border border-gray-300 rounded">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Ignore files newer than (minutes)
                            </label>
                            <input 
                                v-model.number="config.file_monitoring.ignore_newer_than_minutes" 
                                @input="markChanged"
                                type="number" 
                                min="0"
                                class="w-full px-3 py-2 border border-gray-300 rounded">
                            <p class="text-xs text-gray-500 mt-1">
                                Wait before processing files (allows file writes to complete)
                            </p>
                        </div>
                    </div>
                    
                    <div class="mt-4">
                        <label class="block text-sm font-medium text-gray-700 mb-1">
                            File Extensions
                            <span class="text-gray-500 text-xs">(comma-separated)</span>
                        </label>
                        <input 
                            :value="extensionsString" 
                            @input="updateExtensions"
                            type="text" 
                            class="w-full px-3 py-2 border border-gray-300 rounded"
                            placeholder=".fits, .fit, .fts">
                    </div>
                </div>

                <!-- Database Section -->
                <div class="mb-8">
                    <h3 class="text-xl font-semibold mb-4 pb-2 border-b">Database</h3>
                    <div class="grid grid-cols-1 gap-4">
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Database Type
                            </label>
                            <input 
                                :value="config.database.type" 
                                type="text" 
                                class="form-input bg-gray-100" 
                                readonly>
                            <p class="text-xs text-gray-500 mt-1">
                                Currently only SQLite is supported
                            </p>
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Connection String
                            </label>
                            <input 
                                :value="config.database.connection_string" 
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded bg-gray-100 font-mono text-sm" 
                                readonly>
                            <p class="text-xs text-gray-500 mt-1">
                                Auto-generated from database path
                            </p>
                        </div>
                    </div>
                </div>

                <!-- Logging Section -->
                <div class="mb-8">
                    <h3 class="text-xl font-semibold mb-4 pb-2 border-b">Logging</h3>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Log Level
                            </label>
                            <select 
                                v-model="config.logging.level" 
                                @change="markChanged"
                                class="form-input">
                                <option value="DEBUG">DEBUG</option>
                                <option value="INFO">INFO</option>
                                <option value="WARNING">WARNING</option>
                                <option value="ERROR">ERROR</option>
                                <option value="CRITICAL">CRITICAL</option>
                            </select>
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Log File
                            </label>
                            <input 
                                v-model="config.logging.file" 
                                @input="markChanged"
                                type="text" 
                                class="w-full px-3 py-2 border border-gray-300 rounded">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Max File Size (bytes)
                            </label>
                            <input 
                                v-model.number="config.logging.max_bytes" 
                                @input="markChanged"
                                type="number" 
                                class="w-full px-3 py-2 border border-gray-300 rounded">
                        </div>
                        
                        <div>
                            <label class="block text-sm font-medium text-gray-700 mb-1">
                                Backup Count
                            </label>
                            <input 
                                v-model.number="config.logging.backup_count" 
                                @input="markChanged"
                                type="number" 
                                min="1"
                                class="w-full px-3 py-2 border border-gray-300 rounded">
                        </div>
                    </div>
                </div>

                <!-- Warning -->
                <div class="p-4 bg-red-50 border border-red-200 rounded">
                    <p class="text-sm text-red-800">
                        ⚠️ <strong>Warning:</strong> Changing configuration requires restarting the application to take effect.
                    </p>
                </div>
            </div>

            <!-- Login Section -->
            <form class="bg-white rounded-lg shadow p-6" @submit.prevent="changePassword">
                <h2 class="text-2xl font-bold mb-2">Login</h2>
                <p class="text-sm text-gray-600 mb-4">Logged in as <strong>{{ username }}</strong>. A new password needs at least {{ minPasswordLength }} characters, and logs you out everywhere else.</p>
                <input type="text" :value="username" autocomplete="username" hidden>
                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div v-for="field in passwordFields" :key="field.name">
                        <label :for="'password-' + field.name" class="block text-sm font-medium text-gray-700 mb-1">{{ field.label }}</label>
                        <input
                            :id="'password-' + field.name"
                            v-model="password[field.name]"
                            type="password"
                            required
                            :autocomplete="field.name === 'current' ? 'current-password' : 'new-password'"
                            class="w-full px-3 py-2 border border-gray-300 rounded">
                    </div>
                </div>
                <div class="mt-4 flex items-center">
                    <button type="submit" :disabled="changingPassword" class="px-4 py-2 rounded font-medium bg-blue-600 text-white hover:bg-blue-700">Change Password</button>
                    <p v-if="passwordMessage" class="text-sm ml-3" :class="passwordFailed ? 'text-red-600' : 'text-green-700'" role="status">{{ passwordMessage }}</p>
                </div>

                <h3 class="text-xl font-semibold mt-8 mb-2 pt-4 border-t">Passkeys</h3>
                <p class="text-sm text-gray-600 mb-4">Log in with your fingerprint, face, PIN or security key. A passkey only works on the address you add it on. Your password keeps working too.</p>
                <ul v-if="passkeys.length" class="divide-y divide-gray-100 mb-4">
                    <li v-for="passkey in passkeys" :key="passkey.id" class="py-2 flex justify-between items-center">
                        <div class="min-w-0">
                            <p class="font-medium text-gray-800 break-words">{{ passkey.name }}</p>
                            <p class="text-xs text-gray-500">{{ passkey.hostname }} · Added {{ formatDate(passkey.created_at) }} · {{ passkey.last_used_at ? 'Last used ' + formatDate(passkey.last_used_at) : 'Not used yet' }}</p>
                        </div>
                        <button type="button" @click="removePasskey(passkey)" class="text-sm text-red-600 hover:text-red-800 ml-3">Remove</button>
                    </li>
                </ul>
                <div v-if="passkeysSupported" class="flex flex-wrap items-center">
                    <input v-model="passkeyName" type="text" maxlength="100" aria-label="Name for the new passkey"
                           placeholder="Name, such as My phone" @keydown.enter.prevent="addPasskey"
                           class="px-3 py-2 border border-gray-300 rounded mr-3">
                    <button type="button" @click="addPasskey" :disabled="addingPasskey" class="px-4 py-2 rounded font-medium bg-blue-600 text-white hover:bg-blue-700">Add Passkey</button>
                </div>
                <p v-else class="text-sm text-gray-600">To add a passkey, open AstroCat at its HTTPS address.</p>
                <p v-if="passkeyMessage" class="text-sm mt-2 text-red-600" role="status">{{ passkeyMessage }}</p>
            </form>
        </div>
    `,
    
    computed: {
        extensionsString() {
            return (this.config.file_monitoring.extensions || []).join(', ');
        },
        
        nextScanTime() {
            if (!this.monitoringStatus?.last_scan || !this.monitoringStatus?.interval_minutes) {
                return 'N/A';
            }
            const lastScan = new Date(this.monitoringStatus.last_scan);
            const nextScan = new Date(lastScan.getTime() + (this.monitoringStatus.interval_minutes * 60 * 1000));
            return this.formatDateTime(nextScan.toISOString());
        }
    },

    
    methods: {
        async loadUsername() {
            const response = await axios.get('/api/auth/status');
            this.username = response.data.username;
            this.minPasswordLength = response.data.min_password_length;
        },

        async loadPasskeys() {
            this.passkeys = (await axios.get('/api/auth/passkeys')).data;
        },

        async addPasskey() {
            this.passkeyMessage = '';
            this.addingPasskey = true;
            try {
                await Passkeys.add(this.passkeyName);
                this.passkeyName = '';
                await this.loadPasskeys();
            } catch (error) {
                this.passkeyMessage = Passkeys.describe(error);
            } finally {
                this.addingPasskey = false;
            }
        },

        async removePasskey(passkey) {
            if (!confirm(`Remove the passkey "${passkey.name}"? You won't be able to log in with it any more.`)) return;
            this.passkeyMessage = '';
            try {
                await axios.delete(`/api/auth/passkeys/${passkey.id}`);
                await this.loadPasskeys();
            } catch (error) {
                this.passkeyMessage = error.response?.data?.detail || 'Failed to remove the passkey';
            }
        },

        formatDate(date) {
            return new Date(date).toLocaleDateString();
        },

        async changePassword() {
            this.passwordFailed = this.password.new !== this.password.repeat;
            this.passwordMessage = this.passwordFailed ? "The new passwords don't match" : '';
            if (this.passwordFailed) return;
            this.changingPassword = true;
            try {
                const response = await axios.post('/api/auth/password', {
                    current_password: this.password.current,
                    new_password: this.password.new
                });
                this.passwordMessage = response.data.message;
                this.password = { current: '', new: '', repeat: '' };
            } catch (error) {
                this.passwordFailed = true;
                this.passwordMessage = error.response?.data?.detail || 'Failed to change the password';
            } finally {
                this.changingPassword = false;
            }
        },

        async loadConfiguration() {
            try {
                this.loading = true;
                const response = await axios.get('/api/config');
                this.config = response.data;
                this.originalConfig = JSON.parse(JSON.stringify(response.data));
                this.hasChanges = false;
            } catch (error) {
                console.error('Error loading configuration:', error);
                this.$root.errorMessage = 'Failed to load configuration';
            } finally {
                this.loading = false;
            }
        },
        
        async saveConfiguration() {
            if (!confirm('Save configuration? This will require restarting the application.')) {
                return;
            }
            
            try {
                this.saving = true;
                await axios.put('/api/config', this.config);
                this.originalConfig = JSON.parse(JSON.stringify(this.config));
                this.hasChanges = false;
                alert('Configuration saved successfully. Please restart the application.');
            } catch (error) {
                console.error('Error saving configuration:', error);
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to save configuration';
            } finally {
                this.saving = false;
            }
        },
        
        resetChanges() {
            if (confirm('Discard all changes?')) {
                this.config = JSON.parse(JSON.stringify(this.originalConfig));
                this.hasChanges = false;
            }
        },
        
        markChanged() {
            this.hasChanges = true;
        },
        
        updateExtensions(event) {
            const value = event.target.value;
            this.config.file_monitoring.extensions = value
                .split(',')
                .map(ext => ext.trim())
                .filter(ext => ext.length > 0);
            this.markChanged();
        },
        
        // Monitoring methods
        async loadMonitoringStatus() {
            try {
                const response = await axios.get('/api/monitoring/status');
                this.monitoringEnabled = response.data.enabled;
                this.monitoringStatus = response.data;
            } catch (error) {
                console.error('Error loading monitoring status:', error);
            }
        },
        
        async toggleMonitoring() {
            try {
                this.loading = true;
                if (this.monitoringEnabled) {
                    await axios.post('/api/monitoring/stop');
                    this.monitoringEnabled = false;
                } else {
                    await axios.post('/api/monitoring/start', {
                        enabled: true,
                        interval_minutes: this.config.file_monitoring.scan_interval_minutes || 5,
                        ignore_files_newer_than_minutes: this.config.file_monitoring.ignore_newer_than_minutes ?? 30
                    });
                    this.monitoringEnabled = true;
                }
                await this.loadMonitoringStatus();
            } catch (error) {
                console.error('Error toggling monitoring:', error);
                this.$root.errorMessage = error.response?.data?.detail || 'Failed to toggle monitoring';
            } finally {
                this.loading = false;
            }
        },
        
        startStatusPolling() {
            if (this.statusPolling) {
                clearInterval(this.statusPolling);
            }
            this.statusPolling = setInterval(async () => {
                await this.loadMonitoringStatus();
            }, 10000); // Poll every 10 seconds
        },
        
        formatTime(isoString) {
            return new Date(isoString).toLocaleTimeString();
        },
        
        formatDateTime(isoString) {
            return new Date(isoString).toLocaleString();
        },

        async restartServer() {
            if (!confirm('Restart the server? This stops any import or S3 backup in progress. The page will reload after restart.')) {
                return;
            }
            
            try {
                await axios.post('/api/restart');
                
                // Reload once the new server answers
                const reloadWhenReady = async () => {
                    try {
                        await axios.get('/health', { timeout: 2000 });
                        window.location.reload();
                    } catch (e) {
                        setTimeout(reloadWhenReady, 1000);
                    }
                };
                setTimeout(reloadWhenReady, 3000);
                
                this.$root.errorMessage = 'Server restarting... Page will reload shortly.';
            } catch (error) {
                console.error('Error restarting server:', error);
                this.$root.errorMessage = 'Failed to restart server';
            }
        }
    },
    
    async mounted() {
        this.loadUsername();
        this.loadPasskeys();
        await this.loadConfiguration();
        await this.loadMonitoringStatus();
        this.startStatusPolling();
    },
    
    beforeUnmount() {
        if (this.statusPolling) {
            clearInterval(this.statusPolling);
        }
    }
};

window.ConfigurationTab = ConfigurationTab;
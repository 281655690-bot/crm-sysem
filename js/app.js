/**
 * 客户管理系统 - 核心逻辑（含权限管理 + CloudBase 云端同步）
 */

// ==================== 云端同步 ====================
const CloudSync = {
    app: null,
    db: null,
    enabled: false,
    ready: false,
    syncing: false,
    envId: 'yueyi',
    pollingInterval: null,

    async init() {
        try {
            await this.loadSDK();
            // 注册 CloudBase 模块（v1 SDK 需要先 use 注册）
            if (window.cloudbase_auth) window.cloudbase.use(window.cloudbase_auth);
            if (window.cloudbase_database) window.cloudbase.use(window.cloudbase_database);
            this.app = window.cloudbase.init({ env: this.envId });
            const auth = this.app.auth();
            await auth.signInAnonymously();
            this.db = this.app.database();
            this.enabled = true;
            this.ready = true;
            await this.pull();
            this.startPolling();
            Logger.add('云端同步', 'CloudBase 连接成功');
        } catch (e) {
            console.error('CloudBase 初始化失败:', e);
            this.enabled = false;
            this.ready = false;
            const errMsg = e && e.message ? e.message : String(e);
            Logger.add('云端同步', `CloudBase 初始化失败: ${errMsg}`);
            setTimeout(() => {
                alert(`CloudBase 连接失败: ${errMsg}\n\n请检查:\n1. 数据库权限是否设为 read/write: true\n2. 安全域名是否配置\n3. 匿名登录是否已在控制台开启\n4. 网络连接是否正常`);
            }, 1000);
            // 不阻塞应用启动，继续用本地数据
        }
    },

    async loadSDK() {
        if (window.cloudbase) return;
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://imgcache.qq.com/qcloud/cloudbase-js-sdk/1.7.1/cloudbase.js';
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('CloudBase SDK 加载失败'));
            document.head.appendChild(script);
        });
    },

    async push() {
        if (!this.enabled || !this.ready || !this.db || this.syncing) return;
        this.syncing = true;
        try {
            const now = Date.now();
            await Promise.all([
                this.db.collection('customers').doc('all').set({
                    data: Storage.get('customers') || [],
                    updatedAt: now
                }),
                this.db.collection('orders').doc('all').set({
                    data: Storage.get('orders') || [],
                    updatedAt: now
                }),
                this.db.collection('users').doc('all').set({
                    salespeople: Storage.get('salespeople') || [],
                    clerk_password: Storage.get('clerk_password') || 'admin',
                    claim_requests: Storage.get('claim_requests') || [],
                    updatedAt: now
                }),
                this.db.collection('logs').doc('all').set({
                    data: Storage.get('logs') || [],
                    updatedAt: now
                })
            ]);
            Storage.set('last_sync', now, true); // true 表示不触发再次同步
        } catch (e) {
            console.error('同步失败:', e);
        } finally {
            this.syncing = false;
        }
    },

    async pull() {
        if (!this.enabled || !this.ready || !this.db || this.syncing) return;
        this.syncing = true;
        try {
            const [customersRes, ordersRes, usersRes, logsRes] = await Promise.all([
                this.db.collection('customers').doc('all').get(),
                this.db.collection('orders').doc('all').get(),
                this.db.collection('users').doc('all').get(),
                this.db.collection('logs').doc('all').get()
            ]);

            const lastSync = Storage.get('last_sync') || 0;
            const customersDoc = customersRes.data && customersRes.data[0];
            const ordersDoc = ordersRes.data && ordersRes.data[0];
            const usersDoc = usersRes.data && usersRes.data[0];
            const logsDoc = logsRes.data && logsRes.data[0];

            const maxUpdatedAt = Math.max(
                customersDoc ? customersDoc.updatedAt || 0 : 0,
                ordersDoc ? ordersDoc.updatedAt || 0 : 0,
                usersDoc ? usersDoc.updatedAt || 0 : 0,
                logsDoc ? logsDoc.updatedAt || 0 : 0
            );

            if (maxUpdatedAt > lastSync) {
                if (customersDoc) {
                    Storage.set('customers', customersDoc.data || [], true);
                    customers = customersDoc.data || [];
                }
                if (ordersDoc) {
                    Storage.set('orders', ordersDoc.data || [], true);
                    orders = ordersDoc.data || [];
                }
                if (usersDoc) {
                    Storage.set('salespeople', usersDoc.salespeople || [], true);
                    Storage.set('claim_requests', usersDoc.claim_requests || [], true);
                    Storage.set('clerk_password', usersDoc.clerk_password || 'admin', true);
                    salespeople = usersDoc.salespeople || [];
                    claimRequests = usersDoc.claim_requests || [];
                }
                if (logsDoc) {
                    Storage.set('logs', logsDoc.data || [], true);
                }
                Storage.set('last_sync', maxUpdatedAt, true);
                App.refreshAll();
                Logger.add('云端同步', '已从云端拉取最新数据');
            }
        } catch (e) {
            console.error('拉取失败:', e);
        } finally {
            this.syncing = false;
        }
    },

    startPolling() {
        if (this.pollingInterval) clearInterval(this.pollingInterval);
        this.pollingInterval = setInterval(() => this.pull(), 10000);
    },

    stop() {
        this.enabled = false;
        this.ready = false;
        if (this.pollingInterval) {
            clearInterval(this.pollingInterval);
            this.pollingInterval = null;
        }
    }
};

// ==================== 数据存储 ====================
const Storage = {
    get(key) {
        const data = localStorage.getItem('crm_' + key);
        return data ? JSON.parse(data) : null;
    },
    set(key, value, skipSync = false) {
        localStorage.setItem('crm_' + key, JSON.stringify(value));
        if (!skipSync && typeof CloudSync !== 'undefined' && CloudSync.enabled && CloudSync.ready && !CloudSync.syncing && ['customers', 'salespeople', 'orders', 'claim_requests', 'logs', 'clerk_password'].includes(key)) {
            CloudSync.push();
        }
    },
    clear() {
        ['customers', 'salespeople', 'orders', 'session', 'logs', 'claim_requests', 'last_sync', 'clerk_password'].forEach(k => localStorage.removeItem('crm_' + k));
    }
};

// ==================== 操作日志 ====================
const Logger = {
    add(action, detail) {
        let logs = Storage.get('logs') || [];
        logs.unshift({
            time: new Date().toISOString(),
            user: Auth.getCurrentUserName(),
            role: Auth.isClerk() ? '文员' : '销售人员',
            action,
            detail
        });
        // 只保留最近 500 条日志
        if (logs.length > 500) logs = logs.slice(0, 500);
        Storage.set('logs', logs);
    },
    getLogs() {
        return Storage.get('logs') || [];
    }
};

// ==================== 权限管理 ====================
const Auth = {
    session: null,

    // 登录
    login(role, salespersonId = null) {
        this.session = { role, salespersonId, loginTime: new Date().toISOString() };
        Storage.set('session', this.session);
    },

    // 退出
    logout() {
        this.session = null;
        localStorage.removeItem('crm_session');
    },

    // 检查是否已登录
    isLoggedIn() {
        if (!this.session) {
            this.session = Storage.get('session');
        }
        return !!this.session;
    },

    // 是否文员
    isClerk() {
        return this.session && this.session.role === 'clerk';
    },

    // 是否销售
    isSalesperson() {
        return this.session && this.session.role === 'salesperson';
    },

    // 当前销售ID
    getCurrentSalespersonId() {
        return this.session ? this.session.salespersonId : null;
    },

    // 获取当前销售名称
    getCurrentUserName() {
        if (this.isClerk()) return '文员';
        const sp = salespeople.find(s => s.id === this.getCurrentSalespersonId());
        return sp ? sp.name : '未知';
    }
};

// ==================== 数据模型 ====================
let customers = Storage.get('customers') || [];
let salespeople = Storage.get('salespeople') || [];
let orders = Storage.get('orders') || [];
let claimRequests = Storage.get('claim_requests') || [];

// ==================== 工具函数 ====================
const Utils = {
    uuid() {
        return Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
    },
    formatDate(date) {
        const d = new Date(date);
        return d.toISOString().split('T')[0];
    },
    formatDateTime(date) {
        const d = new Date(date);
        return d.toLocaleString('zh-CN');
    },
    formatMoney(amount) {
        return '¥' + parseFloat(amount).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    },
    daysBetween(date1, date2) {
        const d1 = new Date(date1);
        const d2 = new Date(date2);
        return Math.floor((d2 - d1) / (1000 * 60 * 60 * 24));
    },
    escapeHtml(str) {
        if (!str) return '';
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    },
    generateCode() {
        let maxNum = 0;
        customers.forEach(c => {
            if (c.code && /^KH-\d+$/.test(c.code)) {
                const num = parseInt(c.code.substring(3));
                if (!isNaN(num) && num > maxNum) maxNum = num;
            }
        });
        return 'KH-' + String(maxNum + 1).padStart(3, '0');
    },
    // 读取文件内容
    readFile(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(e.target.result);
            reader.onerror = () => reject(new Error('文件读取失败'));
            reader.readAsText(file, 'UTF-8');
        });
    },
    // 解析 CSV 文本（支持简单逗号分割，处理引号）
    parseCSV(text) {
        const lines = text.split('\n').filter(l => l.trim());
        return lines.map(line => {
            const result = [];
            let current = '';
            let inQuotes = false;
            for (let i = 0; i < line.length; i++) {
                const char = line[i];
                if (char === '"') {
                    inQuotes = !inQuotes;
                } else if (char === ',' && !inQuotes) {
                    result.push(current.trim());
                    current = '';
                } else {
                    current += char;
                }
            }
            result.push(current.trim());
            return result;
        });
    },
    // 导出数据为 xlsx
    exportToXlsx(data, columns, filename) {
        if (typeof XLSX === 'undefined') {
            alert('导出功能加载失败，请检查网络连接后重试');
            return;
        }
        const rows = data.map(row => {
            const r = {};
            columns.forEach(col => {
                r[col.header] = col.format ? col.format(row[col.key]) : (row[col.key] || '');
            });
            return r;
        });
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
        XLSX.writeFile(wb, filename);
    }
};

// ==================== 业务逻辑 ====================
const Business = {
    checkPublicPool(customer) {
        const now = new Date();
        const customerOrders = orders.filter(o => o.customerId === customer.id).sort((a, b) => new Date(b.orderDate) - new Date(a.orderDate));
        const lastOrder = customerOrders[0];

        if (lastOrder) {
            const daysSinceLastOrder = Utils.daysBetween(lastOrder.orderDate, now);
            if (daysSinceLastOrder > 180) {
                return { shouldMove: true, reason: '超过6个月无新订单', days: daysSinceLastOrder };
            }
        } else {
            const daysSinceCreated = Utils.daysBetween(customer.createdDate, now);
            if (daysSinceCreated > 90) {
                return { shouldMove: true, reason: '超过3个月未成交', days: daysSinceCreated };
            }
        }
        return { shouldMove: false };
    },

    updateAllStatus() {
        let moved = 0;
        customers.forEach(c => {
            if (c.status === 'active') {
                const check = this.checkPublicPool(c);
                if (check.shouldMove) {
                    c.status = 'public_pool';
                    c.movedToPoolDate = Utils.formatDate(new Date());
                    c.movedToPoolReason = check.reason;
                    moved++;
                }
            }
        });
        if (moved > 0) {
            Storage.set('customers', customers);
        }
        return moved;
    },

    getCustomerOrderAmount(customerId) {
        return orders.filter(o => o.customerId === customerId).reduce((sum, o) => sum + parseFloat(o.amount), 0);
    },

    getCustomerOrderCount(customerId) {
        return orders.filter(o => o.customerId === customerId).length;
    },

    getCustomerLastOrderDate(customerId) {
        const customerOrders = orders.filter(o => o.customerId === customerId).sort((a, b) => new Date(b.orderDate) - new Date(a.orderDate));
        return customerOrders.length > 0 ? customerOrders[0].orderDate : null;
    },

    getAtRiskCustomers() {
        const now = new Date();
        return customers.filter(c => c.status === 'active').map(c => {
            const customerOrders = orders.filter(o => o.customerId === c.id).sort((a, b) => new Date(b.orderDate) - new Date(a.orderDate));
            const lastOrder = customerOrders[0];
            let daysLeft, riskType;
            if (lastOrder) {
                const daysSince = Utils.daysBetween(lastOrder.orderDate, now);
                daysLeft = 180 - daysSince;
                riskType = '老客户';
            } else {
                const daysSince = Utils.daysBetween(c.createdDate, now);
                daysLeft = 90 - daysSince;
                riskType = '新客户';
            }
            return { ...c, daysLeft, riskType, lastOrderDate: lastOrder ? lastOrder.orderDate : null };
        }).filter(c => c.daysLeft <= 30 && c.daysLeft > 0).sort((a, b) => a.daysLeft - b.daysLeft);
    },

    getSalespersonStats(salespersonId) {
        const spCustomers = customers.filter(c => c.salespersonId === salespersonId && c.status === 'active');
        const customerIds = spCustomers.map(c => c.id);
        const spOrders = orders.filter(o => customerIds.includes(o.customerId));
        return {
            customerCount: spCustomers.length,
            orderCount: spOrders.length,
            totalAmount: spOrders.reduce((sum, o) => sum + parseFloat(o.amount), 0)
        };
    }
};

// ==================== 渲染 ====================
const Render = {
    customers(filter = '') {
        const tbody = document.getElementById('customersTable');
        const currentSpId = Auth.getCurrentSalespersonId();

        let filtered = customers.filter(c => c.status === 'active');

        // 销售只能看到自己的客户
        if (Auth.isSalesperson()) {
            filtered = filtered.filter(c => c.salespersonId === currentSpId);
        }

        if (filter) {
            filtered = filtered.filter(c => c.name.includes(filter) || (c.phone && c.phone.includes(filter)));
        }

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="12"><div class="empty-state"><span class="icon">📭</span>暂无客户</div></td></tr>';
            return;
        }

        const isClerk = Auth.isClerk();
        tbody.innerHTML = filtered.map(c => {
            const salesperson = salespeople.find(s => s.id === c.salespersonId);
            const lastOrderDate = Business.getCustomerLastOrderDate(c.id);
            const orderAmount = Business.getCustomerOrderAmount(c.id);
            const check = Business.checkPublicPool(c);
            const statusClass = check.daysLeft && check.daysLeft <= 30 ? 'status-risk' : 'status-active';
            const statusText = check.daysLeft && check.daysLeft <= 30 ? `即将划拨 (${check.daysLeft}天)` : '正常';

            // 操作按钮根据权限控制
            let actions = '';
            if (isClerk) {
                actions = `
                    <button class="btn btn-xs btn-primary" onclick="App.editCustomer('${c.id}')">编辑</button>
                    <button class="btn btn-xs btn-secondary" onclick="App.moveToPublicPool('${c.id}')">移入公共库</button>
                    <button class="btn btn-xs btn-danger" onclick="App.deleteCustomer('${c.id}')">删除</button>
                `;
            }
            // 销售人员只能查看，无操作按钮

            return `
                <tr>
                    <td><code style="background:#f0f0f0;padding:2px 6px;border-radius:4px;">${Utils.escapeHtml(c.code || '-')}</code></td>
                    <td><strong>${Utils.escapeHtml(c.name)}</strong></td>
                    <td>${Utils.escapeHtml(c.phone || '-')}${c.email ? '<br><small>' + Utils.escapeHtml(c.email) + '</small>' : ''}</td>
                    <td>${salesperson ? Utils.escapeHtml(salesperson.name) : '<span style="color:#999">未分配</span>'}</td>
                    <td>${c.createdDate}</td>
                    <td>${c.contractStartDate || '<span style="color:#999">-</span>'}</td>
                    <td>${c.contractEndDate || '<span style="color:#999">-</span>'}</td>
                    <td>${lastOrderDate || '<span style="color:#999">无</span>'}</td>
                    <td>${orderAmount > 0 ? Utils.formatMoney(orderAmount) : '<span style="color:#999">-</span>'}</td>
                    <td><span class="status-badge ${statusClass}">${statusText}</span></td>
                    <td>${Utils.escapeHtml(c.notes || '-')}</td>
                    <td>${actions}</td>
                </tr>
            `;
        }).join('');
    },

    publicPool(filter = '') {
        const tbody = document.getElementById('publicPoolTable');
        let filtered = customers.filter(c => c.status === 'public_pool');
        const isClerk = Auth.isClerk();
        const currentSpId = Auth.getCurrentSalespersonId();

        if (filter) {
            filtered = filtered.filter(c => c.name.includes(filter));
        }

        if (filtered.length === 0) {
            tbody.innerHTML = '<tr><td colspan="8"><div class="empty-state"><span class="icon">🌐</span>公共库暂无客户</div></td></tr>';
            return;
        }

        tbody.innerHTML = filtered.map(c => {
            const originalSalesperson = c.originalSalespersonId ? salespeople.find(s => s.id === c.originalSalespersonId) : null;
            const orderCount = Business.getCustomerOrderCount(c.id);
            const orderAmount = Business.getCustomerOrderAmount(c.id);

            let actions = '';
            if (isClerk) {
                actions = `
                    <button class="btn btn-xs btn-success" onclick="App.showAssignModal('${c.id}')">分配</button>
                    <button class="btn btn-xs btn-danger" onclick="App.deleteCustomer('${c.id}')">删除</button>
                `;
            } else if (currentSpId) {
                // 销售人员：检查是否已申请
                const existingRequest = claimRequests.find(r => r.customerId === c.id && r.salespersonId === currentSpId && r.status === 'pending');
                if (existingRequest) {
                    actions = `<span class="status-badge status-public">申请中</span>`;
                } else {
                    actions = `<button class="btn btn-xs btn-success" onclick="App.requestClaim('${c.id}')">申请认领</button>`;
                }
            }

            return `
                <tr>
                    <td><code style="background:#f0f0f0;padding:2px 6px;border-radius:4px;">${Utils.escapeHtml(c.code || '-')}</code></td>
                    <td><strong>${Utils.escapeHtml(c.name)}</strong></td>
                    <td>${Utils.escapeHtml(c.phone || '-')}</td>
                    <td>${originalSalesperson ? Utils.escapeHtml(originalSalesperson.name) : '<span style="color:#999">-</span>'}</td>
                    <td>${c.movedToPoolDate || '-'}</td>
                    <td>${orderCount}笔 / ${orderAmount > 0 ? Utils.formatMoney(orderAmount) : '-'}</td>
                    <td>${Utils.escapeHtml(c.notes || '-')}</td>
                    <td>${actions}</td>
                </tr>
            `;
        }).join('');
    },

    orders() {
        const tbody = document.getElementById('ordersTable');
        const currentSpId = Auth.getCurrentSalespersonId();
        let sortedOrders = [...orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

        // 销售只能看到自己客户的订单
        if (Auth.isSalesperson()) {
            const myCustomerIds = customers.filter(c => c.salespersonId === currentSpId).map(c => c.id);
            sortedOrders = sortedOrders.filter(o => myCustomerIds.includes(o.customerId));
        }

        if (sortedOrders.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="icon">📭</span>暂无订单</div></td></tr>';
            return;
        }

        const isClerk = Auth.isClerk();
        tbody.innerHTML = sortedOrders.map(o => {
            const customer = customers.find(c => c.id === o.customerId);
            const deleteBtn = isClerk ? `<button class="btn btn-xs btn-danger" onclick="App.deleteOrder('${o.id}')">删除</button>` : '';
            return `
                <tr>
                    <td>${o.id}</td>
                    <td>${customer ? Utils.escapeHtml(customer.name) : '<span style="color:#c62828">' + Utils.escapeHtml(o.customerName) + ' (未匹配)</span>'}</td>
                    <td>${o.orderDate}</td>
                    <td>${Utils.formatMoney(o.amount)}</td>
                    <td>${Utils.formatDateTime(o.createdAt)}</td>
                    <td>${deleteBtn}</td>
                </tr>
            `;
        }).join('');
    },

    salespeople() {
        const tbody = document.getElementById('salespeopleTable');
        if (!Auth.isClerk()) {
            tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="icon">🔒</span>无权访问</div></td></tr>';
            return;
        }

        if (salespeople.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="icon">👤</span>暂无销售人员</div></td></tr>';
            return;
        }

        tbody.innerHTML = salespeople.map(s => {
            const stats = Business.getSalespersonStats(s.id);
            return `
                <tr>
                    <td><strong>${Utils.escapeHtml(s.name)}</strong></td>
                    <td><code>${Utils.escapeHtml(s.password || '123456')}</code></td>
                    <td>${stats.customerCount}</td>
                    <td>${stats.orderCount}</td>
                    <td>${Utils.formatMoney(stats.totalAmount)}</td>
                    <td><button class="btn btn-xs btn-danger" onclick="App.deleteSalesperson('${s.id}')">删除</button></td>
                </tr>
            `;
        }).join('');
    },

    claimReview() {
        const tbody = document.getElementById('claimReviewTable');
        if (!Auth.isClerk()) {
            tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="icon">🔒</span>无权访问</div></td></tr>';
            return;
        }

        const pendingRequests = claimRequests.filter(r => r.status === 'pending').sort((a, b) => new Date(b.requestTime) - new Date(a.requestTime));

        if (pendingRequests.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><span class="icon">📭</span>暂无待审核的认领申请</div></td></tr>';
            return;
        }

        tbody.innerHTML = pendingRequests.map(r => {
            const customer = customers.find(c => c.id === r.customerId);
            const sp = salespeople.find(s => s.id === r.salespersonId);
            return `
                <tr>
                    <td>${Utils.formatDateTime(r.requestTime)}</td>
                    <td>${sp ? Utils.escapeHtml(sp.name) : '未知'}</td>
                    <td>${customer ? Utils.escapeHtml(customer.name) : '未知'}</td>
                    <td><code>${customer ? Utils.escapeHtml(customer.code || '-') : '-'}</code></td>
                    <td><span class="status-badge status-public">待审核</span></td>
                    <td>
                        <button class="btn btn-xs btn-success" onclick="App.approveClaim('${r.id}')">通过</button>
                        <button class="btn btn-xs btn-danger" onclick="App.rejectClaim('${r.id}')">拒绝</button>
                    </td>
                </tr>
            `;
        }).join('');
    },

    salespersonSelect(selectId, selectedId = '') {
        const select = document.getElementById(selectId);
        const isClerk = Auth.isClerk();
        const currentSpId = Auth.getCurrentSalespersonId();

        let options = '<option value="">-- 请选择 --</option>';
        if (isClerk) {
            options += '<option value="public_pool">公共库（不分配）</option>';
        }

        salespeople.forEach(s => {
            // 销售只能选自己
            if (!isClerk && s.id !== currentSpId) return;
            options += `<option value="${s.id}" ${s.id === selectedId ? 'selected' : ''}>${Utils.escapeHtml(s.name)}</option>`;
        });
        select.innerHTML = options;
    },

    dashboard() {
        const isClerk = Auth.isClerk();
        const currentSpId = Auth.getCurrentSalespersonId();

        // 统计数据
        let activeCustomers = customers.filter(c => c.status === 'active');
        let publicPoolCustomers = customers.filter(c => c.status === 'public_pool');
        let totalOrders = orders;
        let totalAmount = orders.reduce((sum, o) => sum + parseFloat(o.amount), 0);
        let allCustomersCount = customers.length;

        // 销售过滤
        if (!isClerk && currentSpId) {
            const myCustomerIds = activeCustomers.filter(c => c.salespersonId === currentSpId).map(c => c.id);
            activeCustomers = activeCustomers.filter(c => c.salespersonId === currentSpId);
            publicPoolCustomers = [];
            totalOrders = totalOrders.filter(o => myCustomerIds.includes(o.customerId));
            totalAmount = totalOrders.reduce((sum, o) => sum + parseFloat(o.amount), 0);
            allCustomersCount = activeCustomers.length;
        }

        document.getElementById('totalCustomers').textContent = allCustomersCount;
        document.getElementById('activeCustomers').textContent = activeCustomers.length;
        document.getElementById('publicPoolCustomers').textContent = publicPoolCustomers.length;
        document.getElementById('totalOrders').textContent = totalOrders.length;
        document.getElementById('totalAmount').textContent = Utils.formatMoney(totalAmount);
        document.getElementById('totalSalespeople').textContent = salespeople.length;

        // 风险客户
        let atRisk = Business.getAtRiskCustomers();
        if (!isClerk && currentSpId) {
            atRisk = atRisk.filter(c => c.salespersonId === currentSpId);
        }
        const atRiskTbody = document.getElementById('atRiskCustomers');
        if (atRisk.length === 0) {
            atRiskTbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#888;padding:20px;">暂无风险客户</td></tr>';
        } else {
            atRiskTbody.innerHTML = atRisk.map(c => {
                const salesperson = salespeople.find(s => s.id === c.salespersonId);
                return `
                    <tr>
                        <td>${Utils.escapeHtml(c.name)}</td>
                        <td>${salesperson ? Utils.escapeHtml(salesperson.name) : '-'}</td>
                        <td>${c.createdDate}</td>
                        <td>${c.lastOrderDate || '<span style="color:#999">无</span>'}</td>
                        <td><span class="status-badge status-risk">${c.riskType}</span></td>
                        <td><strong style="color:#c62828">${c.daysLeft}天</strong></td>
                    </tr>
                `;
            }).join('');
        }

        this.renderMonthlyChart();
    },

    renderMonthlyChart() {
        const now = new Date();
        const months = [];
        for (let i = 5; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            months.push({ label: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, year: d.getFullYear(), month: d.getMonth() });
        }

        const currentSpId = Auth.getCurrentSalespersonId();
        const isClerk = Auth.isClerk();
        let myCustomerIds = [];
        if (!isClerk && currentSpId) {
            myCustomerIds = customers.filter(c => c.salespersonId === currentSpId).map(c => c.id);
        }

        const monthData = months.map(m => {
            let monthOrders = orders.filter(o => {
                const od = new Date(o.orderDate);
                return od.getFullYear() === m.year && od.getMonth() === m.month;
            });
            if (!isClerk && myCustomerIds.length > 0) {
                monthOrders = monthOrders.filter(o => myCustomerIds.includes(o.customerId));
            }
            return {
                label: m.label,
                count: monthOrders.length,
                amount: monthOrders.reduce((sum, o) => sum + parseFloat(o.amount), 0)
            };
        });

        const maxAmount = Math.max(...monthData.map(m => m.amount), 1);
        const chartBars = document.getElementById('chartBars');
        chartBars.innerHTML = monthData.map(m => {
            const height = maxAmount > 0 ? (m.amount / maxAmount) * 100 : 0;
            return `
                <div class="chart-bar" style="height: ${Math.max(height, 4)}%" title="${m.label}: ${Utils.formatMoney(m.amount)}">
                    <span class="chart-bar-value">${m.count}笔</span>
                    <span class="chart-bar-label">${m.label}</span>
                </div>
            `;
        }).join('');
    }
};

// ==================== 应用控制 ====================
const App = {
    currentPage: 'dashboard',

    async init() {
        // 初始化云端同步
        await CloudSync.init();
        // 初始化登录页面（只执行一次）
        this.initLoginPage();
        // 初始化 PWA
        this.initPWA();
        // 检查是否已登录
        if (Auth.isLoggedIn()) {
            this.showApp();
        } else {
            this.showLogin();
        }
    },

    initPWA() {
        let deferredPrompt;
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            deferredPrompt = e;
            const banner = document.getElementById('pwaInstallBanner');
            if (banner) banner.style.display = 'flex';
        });
        const installBtn = document.getElementById('installPwaBtn');
        const dismissBtn = document.getElementById('dismissPwaBtn');
        if (installBtn) {
            installBtn.addEventListener('click', () => {
                if (deferredPrompt) {
                    deferredPrompt.prompt();
                    deferredPrompt.userChoice.then((choiceResult) => {
                        if (choiceResult.outcome === 'accepted') {
                            console.log('User accepted PWA install');
                        }
                        deferredPrompt = null;
                    });
                }
                const banner = document.getElementById('pwaInstallBanner');
                if (banner) banner.style.display = 'none';
            });
        }
        if (dismissBtn) {
            dismissBtn.addEventListener('click', () => {
                const banner = document.getElementById('pwaInstallBanner');
                if (banner) banner.style.display = 'none';
                deferredPrompt = null;
            });
        }
    },

    showLogin() {
        document.getElementById('login-page').style.display = 'flex';
        document.getElementById('app-container').style.display = 'none';
        // 重置登录页面状态，不重新绑定事件
        document.querySelectorAll('.login-option').forEach(o => o.classList.remove('selected'));
        document.getElementById('loginForm').style.display = 'none';
        document.getElementById('salespersonLoginSelect').style.display = 'none';
        document.getElementById('loginPassword').value = '';
    },

    showApp() {
        document.getElementById('login-page').style.display = 'none';
        document.getElementById('app-container').style.display = 'flex';
        this.applyPermissions();

        // 初始化日期
        document.getElementById('currentDate').textContent = new Date().toLocaleDateString('zh-CN', {
            year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
        });
        document.getElementById('currentUser').textContent = Auth.getCurrentUserName();

        // 加载示例数据
        this.loadDemoData();
        Business.updateAllStatus();
        this.bindEvents();
        this.switchPage('dashboard');
    },

    initLoginPage() {
        if (this._loginPageInited) return;
        this._loginPageInited = true;

        const options = document.querySelectorAll('.login-option');
        const loginForm = document.getElementById('loginForm');
        const spSelect = document.getElementById('salespersonLoginSelect');
        const spSelectEl = document.getElementById('loginSalespersonSelect');
        const loginSubmitBtn = document.getElementById('loginSubmitBtn');

        // 填充销售下拉框
        spSelectEl.innerHTML = '<option value="">-- 请选择 --</option>' + salespeople.map(s =>
            `<option value="${s.id}">${Utils.escapeHtml(s.name)}</option>`
        ).join('');

        let selectedRole = '';

        options.forEach(opt => {
            opt.addEventListener('click', () => {
                options.forEach(o => o.classList.remove('selected'));
                opt.classList.add('selected');
                selectedRole = opt.dataset.role;
                document.getElementById('loginPassword').value = '';
                if (selectedRole === 'clerk') {
                    spSelect.style.display = 'none';
                    loginForm.style.display = 'block';
                } else {
                    spSelect.style.display = 'block';
                    loginForm.style.display = 'block';
                }
            });
        });

        loginSubmitBtn.addEventListener('click', () => {
            const password = document.getElementById('loginPassword').value.trim();
            if (!password) {
                alert('请输入密码');
                return;
            }

            if (selectedRole === 'clerk') {
                const clerkPwd = Storage.get('clerk_password') || 'admin';
                if (password !== clerkPwd) {
                    alert('密码错误');
                    return;
                }
                Auth.login('clerk');
                this.showApp();
            } else if (selectedRole === 'salesperson') {
                const spId = spSelectEl.value;
                if (!spId) {
                    alert('请选择你的姓名');
                    return;
                }
                const sp = salespeople.find(s => s.id === spId);
                if (!sp) {
                    alert('销售人员不存在');
                    return;
                }
                const spPassword = sp.password || '123456';
                if (password !== spPassword) {
                    alert('密码错误');
                    return;
                }
                Auth.login('salesperson', spId);
                this.showApp();
            } else {
                alert('请选择登录角色');
            }
        });

        // 回车登录
        document.getElementById('loginPassword').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') loginSubmitBtn.click();
        });
    },

    applyPermissions() {
        const isClerk = Auth.isClerk();
        const appContainer = document.getElementById('app-container');

        if (!isClerk) {
            appContainer.classList.add('salesperson-only');
            document.getElementById('userRole').textContent = '🧑‍💼 销售人员';
        } else {
            appContainer.classList.remove('salesperson-only');
            document.getElementById('userRole').textContent = '👩‍💼 文员';
        }

        // 隐藏/显示管理员导航项
        document.querySelectorAll('.admin-only').forEach(el => {
            el.style.display = isClerk ? '' : 'none';
        });
    },

    refreshAll() {
        if (!Auth.isLoggedIn()) return;
        customers = Storage.get('customers') || [];
        salespeople = Storage.get('salespeople') || [];
        orders = Storage.get('orders') || [];
        claimRequests = Storage.get('claim_requests') || [];
        Business.updateAllStatus();
        this.switchPage(this.currentPage);
    },

    loadDemoData() {
        if (customers.length > 0 || salespeople.length > 0) return;

        const now = new Date();
        const sp1 = { id: Utils.uuid(), name: '王小明', password: '123456' };
        const sp2 = { id: Utils.uuid(), name: '李红梅', password: '123456' };
        salespeople = [sp1, sp2];

        const demoCustomers = [
            { id: Utils.uuid(), code: 'KH-001', name: '深圳科技有限', phone: '13800138001', email: 'tech@example.com', address: '深圳市南山区', notes: '大客户，需重点跟进', salespersonId: sp1.id, createdDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth() - 1, 15)), contractStartDate: '2024-01-01', contractEndDate: '2025-12-31', status: 'active' },
            { id: Utils.uuid(), code: 'KH-002', name: '广州贸易公司', phone: '13900139002', address: '广州市天河区', notes: '', salespersonId: sp2.id, createdDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth() - 2, 10)), contractStartDate: '2024-03-01', contractEndDate: '2025-03-01', status: 'active' },
            { id: Utils.uuid(), code: 'KH-003', name: '上海制造企业', phone: '13700137003', address: '上海市浦东新区', notes: '有长期合作意向', salespersonId: sp1.id, createdDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth() - 5, 5)), contractStartDate: '2023-06-01', contractEndDate: '2025-06-01', status: 'active' },
            { id: Utils.uuid(), code: 'KH-004', name: '北京网络公司', phone: '13600136004', email: 'bj@example.com', address: '北京市朝阳区', notes: '新客户', salespersonId: sp2.id, createdDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth(), 1)), status: 'active' }
        ];

        const demoOrders = [
            { id: 'ORD-' + Utils.uuid().substr(0, 8), customerId: demoCustomers[0].id, customerName: demoCustomers[0].name, orderDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth() - 1, 20)), amount: 15000, createdAt: new Date(now.getFullYear(), now.getMonth() - 1, 20).toISOString() },
            { id: 'ORD-' + Utils.uuid().substr(0, 8), customerId: demoCustomers[0].id, customerName: demoCustomers[0].name, orderDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth(), 5)), amount: 8000, createdAt: new Date(now.getFullYear(), now.getMonth(), 5).toISOString() },
            { id: 'ORD-' + Utils.uuid().substr(0, 8), customerId: demoCustomers[1].id, customerName: demoCustomers[1].name, orderDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth() - 2, 15)), amount: 12000, createdAt: new Date(now.getFullYear(), now.getMonth() - 2, 15).toISOString() },
            { id: 'ORD-' + Utils.uuid().substr(0, 8), customerId: demoCustomers[2].id, customerName: demoCustomers[2].name, orderDate: Utils.formatDate(new Date(now.getFullYear(), now.getMonth() - 5, 10)), amount: 25000, createdAt: new Date(now.getFullYear(), now.getMonth() - 5, 10).toISOString() }
        ];

        customers = demoCustomers;
        orders = demoOrders;
        Storage.set('salespeople', salespeople);
        Storage.set('customers', customers);
        Storage.set('orders', orders);
        // 更新登录页面销售下拉框（如果已初始化）
        const spSelectEl = document.getElementById('loginSalespersonSelect');
        if (spSelectEl) {
            spSelectEl.innerHTML = '<option value="">-- 请选择 --</option>' + salespeople.map(s =>
                `<option value="${s.id}">${Utils.escapeHtml(s.name)}</option>`
            ).join('');
        }
    },

    bindEvents() {
        if (this._eventsBound) return;
        this._eventsBound = true;

        const isClerk = Auth.isClerk();

        // 导航切换
        document.querySelectorAll('.nav-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                const page = item.dataset.page;
                // 销售不能访问管理员页面
                if (!isClerk && item.classList.contains('admin-only')) return;
                this.switchPage(page);
            });
        });

        // 新建客户
        document.getElementById('addCustomerBtn').addEventListener('click', () => this.showCustomerModal());
        if (isClerk) {
            document.getElementById('addPublicPoolCustomerBtn').addEventListener('click', () => {
                this.showCustomerModal();
                document.getElementById('customerSalesperson').value = 'public_pool';
            });
        }

        // 批量导入客户（仅文员）
        if (isClerk) {
            document.getElementById('batchImportCustomerBtn').addEventListener('click', () => this.showModal('batchImportCustomerModal'));
            document.getElementById('closeBatchImportCustomerModal').addEventListener('click', () => this.hideModal('batchImportCustomerModal'));
            document.getElementById('cancelBatchImportCustomerBtn').addEventListener('click', () => this.hideModal('batchImportCustomerModal'));
            document.getElementById('saveBatchImportCustomerBtn').addEventListener('click', () => this.importBatchCustomers());
            document.getElementById('customerBatchData').addEventListener('input', () => this.previewBatchImportCustomers());
        }

        document.getElementById('closeCustomerModal').addEventListener('click', () => this.hideModal('customerModal'));
        document.getElementById('cancelCustomerBtn').addEventListener('click', () => this.hideModal('customerModal'));
        document.getElementById('saveCustomerBtn').addEventListener('click', () => this.saveCustomer());

        // 导入订单
        document.getElementById('importOrderBtn').addEventListener('click', () => this.showModal('orderModal'));
        document.getElementById('closeOrderModal').addEventListener('click', () => this.hideModal('orderModal'));
        document.getElementById('cancelOrderBtn').addEventListener('click', () => this.hideModal('orderModal'));
        document.getElementById('saveOrderBtn').addEventListener('click', () => this.importOrders());
        document.getElementById('orderData').addEventListener('input', () => this.previewImport());

        // 添加销售（仅文员）
        if (isClerk) {
            document.getElementById('addSalespersonBtn').addEventListener('click', () => this.showModal('salespersonModal'));
            document.getElementById('closeSalespersonModal').addEventListener('click', () => this.hideModal('salespersonModal'));
            document.getElementById('cancelSalespersonBtn').addEventListener('click', () => this.hideModal('salespersonModal'));
            document.getElementById('saveSalespersonBtn').addEventListener('click', () => this.saveSalesperson());
        }

        // 分配客户（仅文员）
        if (isClerk) {
            document.getElementById('closeAssignModal').addEventListener('click', () => this.hideModal('assignModal'));
            document.getElementById('cancelAssignBtn').addEventListener('click', () => this.hideModal('assignModal'));
            document.getElementById('saveAssignBtn').addEventListener('click', () => this.assignCustomer());
        }

        // 搜索
        document.getElementById('searchBtn').addEventListener('click', () => {
            Render.customers(document.getElementById('customerSearch').value);
        });
        document.getElementById('customerSearch').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') Render.customers(document.getElementById('customerSearch').value);
        });
        document.getElementById('poolSearchBtn').addEventListener('click', () => {
            Render.publicPool(document.getElementById('poolSearch').value);
        });
        document.getElementById('poolSearch').addEventListener('keypress', (e) => {
            if (e.key === 'Enter') Render.publicPool(document.getElementById('poolSearch').value);
        });

        // 修改密码
        document.getElementById('changePasswordBtn').addEventListener('click', () => this.showChangePasswordModal());
        document.getElementById('closeChangePasswordModal').addEventListener('click', () => this.hideModal('changePasswordModal'));
        document.getElementById('cancelChangePasswordBtn').addEventListener('click', () => this.hideModal('changePasswordModal'));
        document.getElementById('saveChangePasswordBtn').addEventListener('click', () => this.changePassword());

        // 导入订单 - 文件上传
        document.getElementById('orderFileInput').addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            try {
                const text = await Utils.readFile(file);
                document.getElementById('orderData').value = text;
                this.previewImport();
                e.target.value = '';
            } catch (err) {
                alert('文件读取失败：' + err.message);
            }
        });

        // 批量导入客户 - 文件上传
        document.getElementById('customerFileInput').addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            try {
                const text = await Utils.readFile(file);
                document.getElementById('customerBatchData').value = text;
                this.previewBatchImportCustomers();
                e.target.value = '';
            } catch (err) {
                alert('文件读取失败：' + err.message);
            }
        });

        // 导出功能
        document.getElementById('exportCustomersBtn').addEventListener('click', () => this.exportCustomers());
        document.getElementById('exportOrdersBtn').addEventListener('click', () => this.exportOrders());
        document.getElementById('exportLogsBtn').addEventListener('click', () => this.exportLogs());

        // 操作日志
        document.getElementById('closeLogsModal').addEventListener('click', () => this.hideModal('logsModal'));
        document.getElementById('closeLogsBtn').addEventListener('click', () => this.hideModal('logsModal'));
        document.getElementById('logFilterAction').addEventListener('change', () => this.showLogs());
        document.getElementById('logoutBtn').addEventListener('click', () => {
            if (confirm('确定要退出登录吗？')) {
                Auth.logout();
                this.showLogin();
            }
        });

        // 云端同步设置
        document.getElementById('syncSettingsBtn').addEventListener('click', () => this.showSyncSettingsModal());
        document.getElementById('closeSyncSettingsModal').addEventListener('click', () => this.hideModal('syncSettingsModal'));
        document.getElementById('cancelSyncSettingsBtn').addEventListener('click', () => this.hideModal('syncSettingsModal'));
        document.getElementById('saveSyncSettingsBtn').addEventListener('click', () => this.saveSyncSettings());
        document.getElementById('disconnectSyncBtn').addEventListener('click', () => this.disconnectSync());

        // 移动端导航
        document.querySelectorAll('.mobile-nav-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                const page = item.dataset.page;
                if (page === 'settings') {
                    this.showSyncSettingsModal();
                    return;
                }
                if (!Auth.isClerk() && item.classList.contains('admin-only')) return;
                document.querySelectorAll('.mobile-nav-item').forEach(i => i.classList.remove('active'));
                item.classList.add('active');
                this.switchPage(page);
            });
        });
    },

    switchPage(page) {
        this.currentPage = page;

        document.querySelectorAll('.nav-item').forEach(item => {
            item.classList.toggle('active', item.dataset.page === page);
        });

        const titles = { dashboard: '数据看板', customers: '客户档案', 'public-pool': '公共库', orders: '订单管理', salespeople: '销售人员', 'claim-review': '认领审核', logs: '操作日志' };
        document.getElementById('pageTitle').textContent = titles[page] || page;

        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        const pageEl = document.getElementById(page + '-page');
        if (pageEl) {
            pageEl.classList.add('active');
        }

        switch (page) {
            case 'dashboard': Render.dashboard(); break;
            case 'customers': Render.customers(); break;
            case 'public-pool': Render.publicPool(); break;
            case 'orders': Render.orders(); break;
            case 'salespeople': Render.salespeople(); break;
            case 'claim-review': Render.claimReview(); break;
            case 'logs': this.showLogs(); break;
        }
    },

    showModal(modalId) {
        document.getElementById(modalId).classList.add('active');
    },

    hideModal(modalId) {
        document.getElementById(modalId).classList.remove('active');
    },

    showCustomerModal(customer = null) {
        const isClerk = Auth.isClerk();
        const currentSpId = Auth.getCurrentSalespersonId();

        // 销售人员不能新建客户
        if (!customer && !isClerk) {
            alert('无权新建客户');
            return;
        }

        document.getElementById('customerForm').reset();
        document.getElementById('customerId').value = '';
        Render.salespersonSelect('customerSalesperson');

        if (customer) {
            document.getElementById('customerModalTitle').textContent = '编辑客户';
            document.getElementById('customerId').value = customer.id;
            document.getElementById('customerCode').value = customer.code || '';
            document.getElementById('customerName').value = customer.name;
            document.getElementById('customerPhone').value = customer.phone || '';
            document.getElementById('customerEmail').value = customer.email || '';
            document.getElementById('customerAddress').value = customer.address || '';
            document.getElementById('customerNotes').value = customer.notes || '';
            document.getElementById('contractStartDate').value = customer.contractStartDate || '';
            document.getElementById('contractEndDate').value = customer.contractEndDate || '';
            const selectId = customer.status === 'public_pool' ? 'public_pool' : (customer.salespersonId || '');
            Render.salespersonSelect('customerSalesperson', selectId);
        } else {
            document.getElementById('customerModalTitle').textContent = '新建客户';
            document.getElementById('contractStartDate').value = '';
            document.getElementById('contractEndDate').value = '';
            // 销售新建客户默认归属自己
            if (!isClerk && currentSpId) {
                document.getElementById('customerSalesperson').value = currentSpId;
            }
        }

        this.showModal('customerModal');
    },

    saveCustomer() {
        const id = document.getElementById('customerId').value;
        let code = document.getElementById('customerCode').value.trim();
        const name = document.getElementById('customerName').value.trim();
        const phone = document.getElementById('customerPhone').value.trim();
        const email = document.getElementById('customerEmail').value.trim();
        const address = document.getElementById('customerAddress').value.trim();
        const notes = document.getElementById('customerNotes').value.trim();
        const contractStartDate = document.getElementById('contractStartDate').value;
        const contractEndDate = document.getElementById('contractEndDate').value;
        let salespersonId = document.getElementById('customerSalesperson').value;

        const isClerk = Auth.isClerk();
        const currentSpId = Auth.getCurrentSalespersonId();

        // 销售强制归属自己
        if (!isClerk && currentSpId) {
            salespersonId = currentSpId;
        }

        if (!name) {
            alert('请输入客户名称');
            return;
        }

        if (code) {
            const exists = customers.some(c => c.code === code && c.id !== id);
            if (exists) {
                alert('客户编码已存在，请更换');
                return;
            }
        }

        if (id) {
            // 编辑
            const idx = customers.findIndex(c => c.id === id);
            if (idx >= 0) {
                const oldName = customers[idx].name;
                // 销售不能修改归属
                if (!isClerk) {
                    salespersonId = customers[idx].salespersonId;
                }
                customers[idx] = { ...customers[idx], code, name, phone, email, address, notes, contractStartDate, contractEndDate, salespersonId };
                if (isClerk && salespersonId === 'public_pool') {
                    customers[idx].status = 'public_pool';
                    customers[idx].originalSalespersonId = customers[idx].originalSalespersonId || customers[idx].salespersonId;
                    customers[idx].movedToPoolDate = Utils.formatDate(new Date());
                    customers[idx].movedToPoolReason = '手动移入';
                } else if (isClerk) {
                    customers[idx].status = 'active';
                }
                Logger.add('编辑客户', `客户「${oldName}」${oldName !== name ? '改名为「' + name + '」' : ''}`);
            }
        } else {
            // 新建
            if (!code) code = Utils.generateCode();
            if (code && customers.some(c => c.code === code)) {
                code = Utils.generateCode();
            }
            const isPublicPool = isClerk && salespersonId === 'public_pool';
            const sp = salespeople.find(s => s.id === salespersonId);
            customers.push({
                id: Utils.uuid(), code, name, phone, email, address, notes, contractStartDate, contractEndDate,
                salespersonId: isPublicPool ? '' : salespersonId,
                createdDate: Utils.formatDate(new Date()),
                status: isPublicPool ? 'public_pool' : 'active',
                movedToPoolDate: isPublicPool ? Utils.formatDate(new Date()) : null,
                movedToPoolReason: isPublicPool ? '手动移入' : null
            });
            Logger.add('新建客户', `客户「${name}」${sp ? '归属销售：' + sp.name : '（公共库）'}`);
        }

        Storage.set('customers', customers);
        this.hideModal('customerModal');
        Render.customers();
        Render.publicPool();
        Render.dashboard();
    },

    editCustomer(id) {
        const customer = customers.find(c => c.id === id);
        if (!customer) return;

        // 销售只能编辑自己的客户
        if (Auth.isSalesperson() && customer.salespersonId !== Auth.getCurrentSalespersonId()) {
            alert('无权编辑此客户');
            return;
        }

        this.showCustomerModal(customer);
    },

    deleteCustomer(id) {
        if (!Auth.isClerk()) {
            alert('无权删除客户');
            return;
        }
        const customer = customers.find(c => c.id === id);
        if (!customer) return;
        if (!confirm('确定要删除这个客户吗？相关订单也会被删除。')) return;
        customers = customers.filter(c => c.id !== id);
        orders = orders.filter(o => o.customerId !== id);
        Storage.set('customers', customers);
        Storage.set('orders', orders);
        Logger.add('删除客户', `客户「${customer.name}」`);
        Render.customers();
        Render.publicPool();
        Render.orders();
        Render.dashboard();
    },

    moveToPublicPool(id) {
        if (!Auth.isClerk()) {
            alert('无权移入公共库');
            return;
        }
        const customer = customers.find(c => c.id === id);
        if (!customer) return;
        if (!confirm(`确定将「${customer.name}」移入公共库吗？`)) return;

        const sp = customer.salespersonId ? salespeople.find(s => s.id === customer.salespersonId) : null;
        customer.status = 'public_pool';
        customer.originalSalespersonId = customer.salespersonId;
        customer.salespersonId = '';
        customer.movedToPoolDate = Utils.formatDate(new Date());
        customer.movedToPoolReason = '手动移入';

        Storage.set('customers', customers);
        Logger.add('移入公共库', `客户「${customer.name}」从「${sp ? sp.name : '未分配'}」移入公共库`);
        Render.customers();
        Render.publicPool();
        Render.dashboard();
    },

    saveSalesperson() {
        if (!Auth.isClerk()) return;
        const name = document.getElementById('salespersonName').value.trim();
        if (!name) { alert('请输入姓名'); return; }
        const password = document.getElementById('salespersonPassword').value.trim() || '123456';
        salespeople.push({ id: Utils.uuid(), name, password });
        Storage.set('salespeople', salespeople);
        this.hideModal('salespersonModal');
        document.getElementById('salespersonForm').reset();
        Logger.add('添加销售', `销售人员「${name}」`);
        Render.salespeople();
        Render.dashboard();
    },

    deleteSalesperson(id) {
        if (!Auth.isClerk()) return;
        const sp = salespeople.find(s => s.id === id);
        if (!sp) return;
        if (!confirm('确定要删除这个销售人员吗？')) return;
        salespeople = salespeople.filter(s => s.id !== id);
        customers.forEach(c => { if (c.salespersonId === id) c.salespersonId = ''; });
        Storage.set('salespeople', salespeople);
        Storage.set('customers', customers);
        Logger.add('删除销售', `销售人员「${sp.name}」`);
        Render.salespeople();
        Render.customers();
        Render.dashboard();
    },

    previewImport() {
        const data = document.getElementById('orderData').value.trim();
        const preview = document.getElementById('importPreview');
        if (!data) { preview.innerHTML = ''; return; }

        const lines = data.split('\n').filter(l => l.trim());
        const rows = lines.map(line => {
            const parts = line.split(',');
            if (parts.length < 3) return null;
            const customerName = parts[0].trim();
            const orderDate = parts[1].trim();
            const amount = parseFloat(parts[2].trim());
            const customer = customers.find(c => c.name === customerName);
            return { customerName, orderDate, amount, matched: !!customer };
        }).filter(Boolean);

        if (rows.length === 0) { preview.innerHTML = ''; return; }

        preview.innerHTML = `
            <table><thead><tr><th>客户名称</th><th>订单日期</th><th>金额</th><th>匹配状态</th></tr></thead>
            <tbody>${rows.map(r => `<tr><td>${Utils.escapeHtml(r.customerName)}</td><td>${r.orderDate}</td><td>${isNaN(r.amount) ? '格式错误' : Utils.formatMoney(r.amount)}</td><td class="${r.matched ? 'match-ok' : 'match-fail'}">${r.matched ? '✓ 匹配' : '✗ 未匹配'}</td></tr>`).join('')}</tbody>
            </table>
        `;
    },

    importOrders() {
        const data = document.getElementById('orderData').value.trim();
        if (!data) { alert('请输入订单数据'); return; }

        const lines = data.split('\n').filter(l => l.trim());
        let imported = 0;
        const currentSpId = Auth.getCurrentSalespersonId();
        const isClerk = Auth.isClerk();
        const myCustomerIds = !isClerk && currentSpId ? customers.filter(c => c.salespersonId === currentSpId).map(c => c.id) : [];

        lines.forEach(line => {
            const parts = line.split(',');
            if (parts.length < 3) return;
            const customerName = parts[0].trim();
            const orderDate = parts[1].trim();
            const amount = parseFloat(parts[2].trim());
            if (isNaN(amount)) return;

            const customer = customers.find(c => c.name === customerName);
            // 销售只能给自己客户导入订单
            if (!isClerk && customer && !myCustomerIds.includes(customer.id)) {
                return;
            }

            orders.push({
                id: 'ORD-' + Utils.uuid().substr(0, 8),
                customerId: customer ? customer.id : '',
                customerName, orderDate, amount,
                createdAt: new Date().toISOString()
            });
            imported++;
        });

        Storage.set('orders', orders);
        Business.updateAllStatus();
        document.getElementById('orderData').value = '';
        document.getElementById('importPreview').innerHTML = '';
        this.hideModal('orderModal');
        Logger.add('导入订单', `成功导入 ${imported} 条订单`);
        alert(`成功导入 ${imported} 条订单！`);
        Render.orders();
        Render.customers();
        Render.publicPool();
        Render.dashboard();
    },

    deleteOrder(id) {
        if (!Auth.isClerk()) {
            alert('无权删除订单');
            return;
        }
        const order = orders.find(o => o.id === id);
        if (!order) return;
        if (!confirm('确定要删除这个订单吗？')) return;
        orders = orders.filter(o => o.id !== id);
        Storage.set('orders', orders);
        Business.updateAllStatus();
        Logger.add('删除订单', `订单「${order.id}」客户「${order.customerName}」金额 ${Utils.formatMoney(order.amount)}`);
        Render.orders();
        Render.customers();
        Render.publicPool();
        Render.dashboard();
    },

    showAssignModal(customerId) {
        if (!Auth.isClerk()) return;
        const customer = customers.find(c => c.id === customerId);
        if (!customer) return;
        document.getElementById('assignCustomerId').value = customerId;
        document.getElementById('assignCustomerName').value = customer.name;
        Render.salespersonSelect('assignSalesperson');
        this.showModal('assignModal');
    },

    assignCustomer() {
        if (!Auth.isClerk()) return;
        const customerId = document.getElementById('assignCustomerId').value;
        const salespersonId = document.getElementById('assignSalesperson').value;
        if (!salespersonId) { alert('请选择销售人员'); return; }

        const customer = customers.find(c => c.id === customerId);
        const sp = salespeople.find(s => s.id === salespersonId);
        if (customer) {
            const oldSp = customer.salespersonId ? salespeople.find(s => s.id === customer.salespersonId) : null;
            customer.status = 'active';
            customer.originalSalespersonId = customer.salespersonId;
            customer.salespersonId = salespersonId;
            customer.movedToPoolDate = null;
            customer.movedToPoolReason = null;
            Logger.add('分配客户', `客户「${customer.name}」从「${oldSp ? oldSp.name : '公共库'}」分配给「${sp ? sp.name : '未知'}」`);
        }
        Storage.set('customers', customers);
        this.hideModal('assignModal');
        Render.publicPool();
        Render.customers();
        Render.dashboard();
    },

    // 显示操作日志
    showLogs() {
        const logs = Logger.getLogs();
        const filterAction = document.getElementById('logFilterAction').value;
        const filtered = filterAction ? logs.filter(l => l.action === filterAction) : logs;
        const tbody = document.getElementById('logsTable');
        const emptyDiv = document.getElementById('logsEmpty');

        if (filtered.length === 0) {
            tbody.innerHTML = '';
            emptyDiv.style.display = 'block';
        } else {
            emptyDiv.style.display = 'none';
            tbody.innerHTML = filtered.map(l => `
                <tr>
                    <td>${Utils.formatDateTime(l.time)}</td>
                    <td>${Utils.escapeHtml(l.user)}</td>
                    <td>${Utils.escapeHtml(l.role)}</td>
                    <td><span class="status-badge status-active">${Utils.escapeHtml(l.action)}</span></td>
                    <td>${Utils.escapeHtml(l.detail)}</td>
                </tr>
            `).join('');
        }
        this.showModal('logsModal');
    },

    // 显示修改密码弹窗
    showChangePasswordModal() {
        document.getElementById('changePasswordForm').reset();
        this.showModal('changePasswordModal');
    },

    // 修改密码
    changePassword() {
        const oldPassword = document.getElementById('oldPassword').value.trim();
        const newPassword = document.getElementById('newPassword').value.trim();
        const confirmPassword = document.getElementById('confirmPassword').value.trim();

        if (!oldPassword || !newPassword || !confirmPassword) {
            alert('请填写所有密码字段');
            return;
        }

        if (newPassword !== confirmPassword) {
            alert('两次输入的新密码不一致');
            return;
        }

        if (newPassword.length < 4) {
            alert('新密码长度至少4位');
            return;
        }

        if (Auth.isClerk()) {
            // 文员密码
            const clerkPwd = Storage.get('clerk_password') || 'admin';
            if (oldPassword !== clerkPwd) {
                alert('原密码错误');
                return;
            }
            Storage.set('clerk_password', newPassword);
            Logger.add('修改密码', `文员修改密码`);
        } else if (Auth.isSalesperson()) {
            const spId = Auth.getCurrentSalespersonId();
            const sp = salespeople.find(s => s.id === spId);
            if (!sp) {
                alert('销售人员信息异常');
                return;
            }
            const currentPwd = sp.password || '123456';
            if (oldPassword !== currentPwd) {
                alert('原密码错误');
                return;
            }
            sp.password = newPassword;
            Storage.set('salespeople', salespeople);
            Logger.add('修改密码', `销售「${sp.name}」修改密码`);
        } else {
            alert('未登录');
            return;
        }

        alert('密码修改成功，请牢记新密码');
        this.hideModal('changePasswordModal');
    },

    showSyncSettingsModal() {
        const statusDiv = document.getElementById('syncStatus');
        const disconnectBtn = document.getElementById('disconnectSyncBtn');
        document.getElementById('cloudbaseEnvId').value = 'yueyi';
        if (CloudSync.enabled) {
            statusDiv.textContent = '✅ 已连接到 CloudBase（环境：yueyi）';
            statusDiv.style.background = '#e8f5e9';
            statusDiv.style.color = '#2e7d32';
            disconnectBtn.style.display = 'none';
        } else {
            statusDiv.textContent = '❌ 未连接，请检查数据库权限是否允许读写';
            statusDiv.style.background = '#ffebee';
            statusDiv.style.color = '#c62828';
            disconnectBtn.style.display = 'none';
        }
        this.showModal('syncSettingsModal');
    },

    saveSyncSettings() {
        // 环境ID已固定为 yueyi，无需重新配置
        this.hideModal('syncSettingsModal');
        if (CloudSync.enabled) {
            alert('CloudBase 已连接！');
        } else {
            alert('CloudBase 未连接，请检查数据库权限设置。');
        }
    },

    disconnectSync() {
        this.hideModal('syncSettingsModal');
    },

    previewBatchImportCustomers() {
        const preview = document.getElementById('customerImportPreview');
        if (!data) { preview.innerHTML = ''; return; }

        const lines = data.split('\n').filter(l => l.trim());
        const rows = lines.map(line => {
            const parts = line.split(',');
            if (parts.length < 2) return null;
            let code = '', name = '', phone = '', email = '', address = '', notes = '', salespersonName = '';
            if (parts.length >= 7) {
                code = parts[0].trim(); name = parts[1].trim(); phone = (parts[2] || '').trim(); email = (parts[3] || '').trim(); address = (parts[4] || '').trim(); notes = (parts[5] || '').trim(); salespersonName = (parts[6] || '').trim();
            } else {
                name = parts[0].trim(); phone = (parts[1] || '').trim(); email = (parts[2] || '').trim(); address = (parts[3] || '').trim(); notes = (parts[4] || '').trim(); salespersonName = (parts[5] || '').trim();
            }
            if (!name) return null;
            let matchedSalesperson = null;
            if (salespersonName) matchedSalesperson = salespeople.find(s => s.name === salespersonName);
            let status = matchedSalesperson ? 'active' : (salespersonName ? '未匹配（将放入公共库）' : '公共库');
            if (code && customers.some(c => c.code === code)) status = '编码重复';
            return { code, name, phone, email, address, notes, salespersonName, status, matched: !!matchedSalesperson };
        }).filter(Boolean);

        if (rows.length === 0) { preview.innerHTML = ''; return; }

        preview.innerHTML = `
            <table><thead><tr><th>编码</th><th>客户名称</th><th>电话</th><th>归属销售</th><th>状态</th></tr></thead>
            <tbody>${rows.map(r => `<tr><td>${Utils.escapeHtml(r.code || '-')}</td><td>${Utils.escapeHtml(r.name)}</td><td>${Utils.escapeHtml(r.phone || '-')}</td><td>${Utils.escapeHtml(r.salespersonName || '-')}</td><td class="${r.matched ? 'match-ok' : 'match-fail'}">${r.status}</td></tr>`).join('')}</tbody>
            </table>
        `;
    },

    importBatchCustomers() {
        const data = document.getElementById('customerBatchData').value.trim();
        if (!data) { alert('请输入客户数据'); return; }

        const lines = data.split('\n').filter(l => l.trim());
        let imported = 0, failed = 0;

        lines.forEach(line => {
            const parts = line.split(',');
            if (parts.length < 2) { failed++; return; }
            let code = '', name = '', phone = '', email = '', address = '', notes = '', salespersonName = '';
            if (parts.length >= 7) {
                code = parts[0].trim(); name = parts[1].trim(); phone = (parts[2] || '').trim(); email = (parts[3] || '').trim(); address = (parts[4] || '').trim(); notes = (parts[5] || '').trim(); salespersonName = (parts[6] || '').trim();
            } else {
                name = parts[0].trim(); phone = (parts[1] || '').trim(); email = (parts[2] || '').trim(); address = (parts[3] || '').trim(); notes = (parts[4] || '').trim(); salespersonName = (parts[5] || '').trim();
            }
            if (!name) { failed++; return; }
            if (code && customers.some(c => c.code === code)) code = Utils.generateCode();

            let salespersonId = '', status = 'public_pool', movedToPoolDate = Utils.formatDate(new Date()), movedToPoolReason = '批量导入';
            if (salespersonName) {
                const matched = salespeople.find(s => s.name === salespersonName);
                if (matched) { salespersonId = matched.id; status = 'active'; movedToPoolDate = null; movedToPoolReason = null; }
            }
            if (!code) code = Utils.generateCode();

            customers.push({ id: Utils.uuid(), code, name, phone, email, address, notes, salespersonId, createdDate: Utils.formatDate(new Date()), status, movedToPoolDate, movedToPoolReason });
            imported++;
        });

        Storage.set('customers', customers);
        document.getElementById('customerBatchData').value = '';
        document.getElementById('customerImportPreview').innerHTML = '';
        this.hideModal('batchImportCustomerModal');
        Logger.add('批量导入客户', `成功导入 ${imported} 条客户数据${failed > 0 ? '，失败 ' + failed + ' 条' : ''}`);
        alert(`成功导入 ${imported} 条客户数据！${failed > 0 ? '\n失败 ' + failed + ' 条。' : ''}`);
        Render.customers(); Render.publicPool(); Render.dashboard();
    },

    // 导出客户档案
    exportCustomers() {
        let data = customers.filter(c => c.status === 'active');
        if (Auth.isSalesperson()) {
            data = data.filter(c => c.salespersonId === Auth.getCurrentSalespersonId());
        }
        const columns = [
            { header: '客户编码', key: 'code' },
            { header: '客户名称', key: 'name' },
            { header: '联系电话', key: 'phone' },
            { header: '邮箱', key: 'email' },
            { header: '地址', key: 'address' },
            { header: '归属销售', key: 'salespersonId', format: (v) => { const s = salespeople.find(sp => sp.id === v); return s ? s.name : '公共库'; } },
            { header: '建档时间', key: 'createdDate' },
            { header: '合同开始', key: 'contractStartDate' },
            { header: '合同结束', key: 'contractEndDate' },
            { header: '备注', key: 'notes' }
        ];
        Utils.exportToXlsx(data, columns, '客户档案.xlsx');
        Logger.add('导出客户', `导出 ${data.length} 条客户数据`);
    },

    // 导出订单
    exportOrders() {
        let data = [...orders];
        if (Auth.isSalesperson()) {
            const myCustomerIds = customers.filter(c => c.salespersonId === Auth.getCurrentSalespersonId()).map(c => c.id);
            data = data.filter(o => myCustomerIds.includes(o.customerId));
        }
        const columns = [
            { header: '订单编号', key: 'id' },
            { header: '客户名称', key: 'customerName' },
            { header: '订单日期', key: 'orderDate' },
            { header: '金额', key: 'amount', format: (v) => parseFloat(v) },
            { header: '录入时间', key: 'createdAt' }
        ];
        Utils.exportToXlsx(data, columns, '订单数据.xlsx');
        Logger.add('导出订单', `导出 ${data.length} 条订单数据`);
    },

    // 导出日志
    exportLogs() {
        const data = Logger.getLogs();
        const columns = [
            { header: '时间', key: 'time' },
            { header: '用户', key: 'user' },
            { header: '角色', key: 'role' },
            { header: '操作', key: 'action' },
            { header: '详情', key: 'detail' }
        ];
        Utils.exportToXlsx(data, columns, '操作日志.xlsx');
        Logger.add('导出日志', `导出 ${data.length} 条日志记录`);
    },

    // 销售人员申请认领公共库客户
    requestClaim(customerId) {
        if (!Auth.isSalesperson()) {
            alert('只有销售人员可以申请认领');
            return;
        }
        const currentSpId = Auth.getCurrentSalespersonId();
        const customer = customers.find(c => c.id === customerId);
        if (!customer) return;
        if (customer.status !== 'public_pool') {
            alert('该客户不在公共库中');
            return;
        }
        // 检查是否已有待审核申请
        const existing = claimRequests.find(r => r.customerId === customerId && r.salespersonId === currentSpId && r.status === 'pending');
        if (existing) {
            alert('您已提交认领申请，请等待审核');
            return;
        }
        if (!confirm(`确定申请认领客户「${customer.name}」吗？`)) return;

        claimRequests.push({
            id: Utils.uuid(),
            customerId,
            salespersonId: currentSpId,
            status: 'pending',
            requestTime: new Date().toISOString()
        });
        Storage.set('claim_requests', claimRequests);
        Logger.add('申请认领', `销售「${Auth.getCurrentUserName()}」申请认领客户「${customer.name}」`);
        alert('认领申请已提交，等待文员审核');
        Render.publicPool();
    },

    // 文员审核通过认领申请
    approveClaim(requestId) {
        if (!Auth.isClerk()) return;
        const request = claimRequests.find(r => r.id === requestId);
        if (!request || request.status !== 'pending') return;

        const customer = customers.find(c => c.id === request.customerId);
        const sp = salespeople.find(s => s.id === request.salespersonId);
        if (!customer) {
            alert('客户不存在');
            return;
        }

        customer.status = 'active';
        customer.salespersonId = request.salespersonId;
        customer.movedToPoolDate = null;
        customer.movedToPoolReason = null;

        request.status = 'approved';
        request.reviewTime = new Date().toISOString();
        request.reviewer = '文员';

        Storage.set('customers', customers);
        Storage.set('claim_requests', claimRequests);
        Logger.add('审核认领', `通过销售「${sp ? sp.name : '未知'}」对客户「${customer.name}」的认领申请`);
        alert('认领申请已通过');
        Render.claimReview();
        Render.publicPool();
        Render.customers();
        Render.dashboard();
    },

    // 文员拒绝认领申请
    rejectClaim(requestId) {
        if (!Auth.isClerk()) return;
        const request = claimRequests.find(r => r.id === requestId);
        if (!request || request.status !== 'pending') return;
        if (!confirm('确定拒绝该认领申请吗？')) return;

        const customer = customers.find(c => c.id === request.customerId);
        const sp = salespeople.find(s => s.id === request.salespersonId);

        request.status = 'rejected';
        request.reviewTime = new Date().toISOString();
        request.reviewer = '文员';

        Storage.set('claim_requests', claimRequests);
        Logger.add('审核认领', `拒绝销售「${sp ? sp.name : '未知'}」对客户「${customer ? customer.name : '未知'}」的认领申请`);
        alert('认领申请已拒绝');
        Render.claimReview();
        Render.publicPool();
    }
};

// 启动应用
document.addEventListener('DOMContentLoaded', () => App.init());
window.App = App;

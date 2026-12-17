-- CYBER WORLD Phase 5: virtual goods, community rooms, audit trail and safe rule-based helper. Additive only.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS shop_items (id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL,category TEXT NOT NULL,price_points INTEGER NOT NULL CHECK(price_points >= 0),payload TEXT NOT NULL DEFAULT '',active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS user_inventory (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,item_id TEXT NOT NULL REFERENCES shop_items(id),purchased_at TEXT NOT NULL DEFAULT (datetime('now')),UNIQUE(user_id,item_id));
CREATE INDEX IF NOT EXISTS idx_inventory_user ON user_inventory(user_id,purchased_at DESC);
CREATE TABLE IF NOT EXISTS community_rooms (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',room_type TEXT NOT NULL CHECK(room_type IN ('event','stream','voice')),starts_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','live','ended','cancelled')),external_url TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_rooms_schedule ON community_rooms(status,starts_at);
CREATE TABLE IF NOT EXISTS room_attendees (room_id TEXT NOT NULL REFERENCES community_rooms(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,joined_at TEXT NOT NULL DEFAULT (datetime('now')),PRIMARY KEY(room_id,user_id));
CREATE TABLE IF NOT EXISTS security_audit (id TEXT PRIMARY KEY,actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,event_type TEXT NOT NULL,target_type TEXT NOT NULL DEFAULT '',target_id TEXT NOT NULL DEFAULT '',detail TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_security_audit_created ON security_audit(created_at DESC);
INSERT OR IGNORE INTO shop_items(id,name,description,category,price_points,payload) VALUES
('theme-violet','紫曜主题','为个人资料页解锁紫色霓虹主题。','theme',80,'violet'),('theme-matrix','矩阵主题','为个人资料页解锁矩阵绿色主题。','theme',80,'matrix'),('theme-sunset','熔光主题','为个人资料页解锁熔光主题。','theme',80,'sunset'),('badge-pioneer','先驱者徽章','展示你的早期探索者身份。','badge',120,'pioneer'),('badge-creator','创造者徽章','展示你的内容创造者身份。','badge',160,'creator');

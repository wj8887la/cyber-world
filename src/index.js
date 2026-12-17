const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const hex = (buf) => [...new Uint8Array(buf)].map(x=>x.toString(16).padStart(2,"0")).join("");
const randomId = () => crypto.randomUUID();
const hash = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const passwordHash = async (password, salt) => {
  const material = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name:"PBKDF2", salt:enc.encode(salt), iterations:100000, hash:"SHA-256" }, material, 256);
  return hex(bits);
};
const cookie = (name, value, maxAge) =>
  `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
const getCookie = (req, name) => (req.headers.get("Cookie") || "").split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="))?.slice(name.length+1);
const body = async req => { try { return await req.json(); } catch { return {}; } };
const clean = (s, max=4000) => typeof s === "string" ? s.trim().slice(0,max) : "";
const publicUser = u => ({ id:u.id, username:u.username, email:u.email, role:u.role, bio:u.bio, avatar:u.avatar, created_at:u.created_at, points:u.points||0, level:u.level||1, theme:u.theme||"neon" });
const notify = async (env, userId, actorId, kind, message, targetUrl="") => {
  if (!userId || userId === actorId) return;
  await env.DB.prepare("INSERT INTO notifications(id,user_id,actor_id,kind,message,target_url) VALUES(?,?,?,?,?,?)")
    .bind(randomId(),userId,actorId,kind,clean(message,240),clean(targetUrl,300)).run();
};
const award = async (env, userId, points, reason, eventKey) => {
  if (!userId || !points) return;
  await env.DB.prepare("INSERT OR IGNORE INTO points_ledger(id,user_id,points,reason,event_key) VALUES(?,?,?,?,?)")
    .bind(randomId(),userId,points,reason,eventKey).run();
};
const rankUser = async (env, user) => {
  const row=await env.DB.prepare("SELECT COALESCE(SUM(points),0) points FROM points_ledger WHERE user_id=?").bind(user.id).first();
  const points=row?.points||0;
  return {...publicUser(user),points,level:Math.floor(points/100)+1};
};

async function currentUser(req, env) {
  const token = getCookie(req, "cw_session");
  if (!token) return null;
  const tokenHash = await hash(token);
  const row = await env.DB.prepare(
    "SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=? AND sessions.expires_at > datetime('now') AND users.status='active'"
  ).bind(tokenHash).first();
  return row || null;
}
const requireUser = async (req, env) => {
  const u = await currentUser(req, env);
  return u ? { user:u } : { response:json({error:"请先登录"},401) };
};
const requireAdmin = async (req, env) => {
  const r = await requireUser(req, env);
  if (r.response) return r;
  return r.user.role === "admin" ? r : { response:json({error:"需要管理员权限"},403) };
};

async function rateLimit(req, env, action, limit, windowSeconds) {
  const ip=req.headers.get("CF-Connecting-IP") || "unknown";
  const key=await hash(`${action}:${ip}`);
  const now=Math.floor(Date.now()/1000), reset=now+windowSeconds;
  const row=await env.DB.prepare(`INSERT INTO rate_limits(bucket_key,hits,reset_at) VALUES(?,1,?)
    ON CONFLICT(bucket_key) DO UPDATE SET
      hits=CASE WHEN rate_limits.reset_at<=? THEN 1 ELSE rate_limits.hits+1 END,
      reset_at=CASE WHEN rate_limits.reset_at<=? THEN excluded.reset_at ELSE rate_limits.reset_at END
    RETURNING hits,reset_at`).bind(key,reset,now,now).first();
  return row && row.hits>limit;
}

async function route(req, env) {
  const url = new URL(req.url), path = url.pathname, method = req.method;
  if (path === "/api/health") return json({ok:true,service:"CYBER WORLD"});
  if (path === "/api/register" && method === "POST") {
    if(await rateLimit(req,env,"register",5,3600)) return json({error:"注册请求过于频繁，请稍后再试"},429,{"retry-after":"3600"});
    const b = await body(req), username=clean(b.username,24), email=clean(b.email,120).toLowerCase(), password=String(b.password||"");
    if (!/^[\p{L}\p{N}_-]{3,24}$/u.test(username)) return json({error:"用户名需为3-24位字母、数字、下划线或连字符"},400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({error:"邮箱格式不正确"},400);
    if (password.length < 10 || password.length > 128) return json({error:"密码长度需为10-128位"},400);
    const count = await env.DB.prepare("SELECT COUNT(*) n FROM users").first();
    const id=randomId(), salt=b64(crypto.getRandomValues(new Uint8Array(16))), ph=await passwordHash(password,salt);
    const role = count.n === 0 ? "admin" : "user";
    try {
      await env.DB.prepare("INSERT INTO users(id,username,email,password_hash,salt,role) VALUES(?,?,?,?,?,?)")
        .bind(id,username,email,ph,salt,role).run();
    } catch { return json({error:"用户名或邮箱已被使用"},409); }
    return json({ok:true,firstUserIsAdmin:role==="admin",message:role==="admin"?"首位注册用户已成为站长，请妥善保管账号。":"注册成功，请登录。"});
  }
  if (path === "/api/login" && method === "POST") {
    if(await rateLimit(req,env,"login",10,900)) return json({error:"登录尝试过于频繁，请15分钟后再试"},429,{"retry-after":"900"});
    const b=await body(req), identity=clean(b.identity,120).toLowerCase(), password=String(b.password||"");
    const u=await env.DB.prepare("SELECT * FROM users WHERE lower(username)=? OR email=?").bind(identity,identity).first();
    if (!u || u.status!=="active" || await passwordHash(password,u.salt)!==u.password_hash) return json({error:"账号或密码错误"},401);
    const token=b64(crypto.getRandomValues(new Uint8Array(32))), tokenHash=await hash(token);
    await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+7 days'))").bind(tokenHash,u.id).run();
    return json({ok:true,user:publicUser(u)},200,{"set-cookie":cookie("cw_session",token,604800)});
  }
  if (path === "/api/logout" && method === "POST") {
    const token=getCookie(req,"cw_session");
    if(token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await hash(token)).run();
    return json({ok:true},200,{"set-cookie":cookie("cw_session","",0)});
  }
  if (path === "/api/me" && method === "GET") {
    const u=await currentUser(req,env); return json({user:u?await rankUser(env,u):null});
  }
  if(path==="/api/leaderboard" && method==="GET"){
    const rows=await env.DB.prepare(`SELECT u.id,u.username,u.avatar,COALESCE(SUM(pl.points),0) points
      FROM users u LEFT JOIN points_ledger pl ON pl.user_id=u.id WHERE u.status='active'
      GROUP BY u.id ORDER BY points DESC,u.created_at ASC LIMIT 20`).all();
    return json({users:rows.results.map(x=>({...x,level:Math.floor(x.points/100)+1}))});
  }
  if(path==="/api/notifications" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT n.id,n.kind,n.message,n.target_url,n.read_at,n.created_at,a.username actor_name
      FROM notifications n LEFT JOIN users a ON a.id=n.actor_id WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT 60`).bind(r.user.id).all();
    const unread=await env.DB.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL").bind(r.user.id).first();
    return json({notifications:rows.results,unread:unread.n});
  }
  if(path==="/api/notifications/read" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    await env.DB.prepare("UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL").bind(r.user.id).run();
    return json({ok:true});
  }
  if (path === "/api/me" && method === "PATCH") {
    const r=await requireUser(req,env); if(r.response)return r.response;
    const b=await body(req), bio=clean(b.bio,240), avatar=clean(b.avatar,500);
    await env.DB.prepare("UPDATE users SET bio=?,avatar=? WHERE id=?").bind(bio,avatar,r.user.id).run();
    const u=await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(r.user.id).first();
    return json({user:await rankUser(env,u)});
  }
  if (path === "/api/posts" && method === "GET") {
    const rows=await env.DB.prepare(`SELECT p.id,p.user_id,p.title,p.body,p.image_url,p.created_at,u.username,u.avatar,
      (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) likes,
      (SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) comments
      FROM posts p JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 60`).all();
    const u=await currentUser(req,env);
    let liked = [];
    if(u) { const q=await env.DB.prepare("SELECT post_id FROM likes WHERE user_id=?").bind(u.id).all(); liked=q.results.map(x=>x.post_id); }
    return json({posts:rows.results,liked});
  }
  if (path === "/api/posts" && method === "POST") {
    const r=await requireUser(req,env); if(r.response)return r.response;
    const b=await body(req), title=clean(b.title,100), content=clean(b.body,5000), imageUrl=clean(b.image_url,500);
    if(title.length<2||content.length<2)return json({error:"标题和正文至少需要2个字符"},400);
    const id=randomId();
    if(imageUrl && !/^\/media\/uploads\/[a-f0-9-]+\/[a-f0-9-]+\.(jpg|png|webp|gif)$/.test(imageUrl)) return json({error:"图片地址无效，请重新上传"},400);
    await env.DB.prepare("INSERT INTO posts(id,user_id,title,body,image_url) VALUES(?,?,?,?,?)").bind(id,r.user.id,title,content,imageUrl).run();
    await award(env,r.user.id,5,"发布帖子",`post:${id}`);
    return json({ok:true,id});
  }
  const postMatch=path.match(/^\/api\/posts\/([a-f0-9-]+)$/);
  if(postMatch && method==="DELETE"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const post=await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(postMatch[1]).first();
    if(!post)return json({error:"帖子不存在"},404);
    if(post.user_id!==r.user.id && r.user.role!=="admin")return json({error:"无权删除"},403);
    await env.DB.prepare("DELETE FROM posts WHERE id=?").bind(postMatch[1]).run(); return json({ok:true});
  }
  const commentsMatch=path.match(/^\/api\/posts\/([a-f0-9-]+)\/comments$/);
  if(commentsMatch && method==="GET"){
    const rows=await env.DB.prepare("SELECT c.id,c.body,c.created_at,u.username,u.avatar FROM comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.created_at ASC").bind(commentsMatch[1]).all();
    return json({comments:rows.results});
  }
  if(commentsMatch && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const b=await body(req), content=clean(b.body,1200);
    if(content.length<1)return json({error:"评论不能为空"},400);
    const exists=await env.DB.prepare("SELECT id FROM posts WHERE id=?").bind(commentsMatch[1]).first();
    if(!exists)return json({error:"帖子不存在"},404);
    const commentId=randomId();
    await env.DB.prepare("INSERT INTO comments(id,post_id,user_id,body) VALUES(?,?,?,?)").bind(commentId,commentsMatch[1],r.user.id,content).run();
    const owner=await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(commentsMatch[1]).first();
    if(owner){await notify(env,owner.user_id,r.user.id,"comment","有人评论了你的帖子",`#feed`);await award(env,owner.user_id,2,"收到评论",`comment:${commentId}`);}
    await award(env,r.user.id,2,"发表评论",`commenter:${commentId}`);
    return json({ok:true});
  }
  const likeMatch=path.match(/^\/api\/posts\/([a-f0-9-]+)\/like$/);
  if(likeMatch && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const id=likeMatch[1], exists=await env.DB.prepare("SELECT id FROM posts WHERE id=?").bind(id).first();
    if(!exists)return json({error:"帖子不存在"},404);
    const found=await env.DB.prepare("SELECT 1 FROM likes WHERE post_id=? AND user_id=?").bind(id,r.user.id).first();
    if(found)await env.DB.prepare("DELETE FROM likes WHERE post_id=? AND user_id=?").bind(id,r.user.id).run();
    else {
      await env.DB.prepare("INSERT INTO likes(post_id,user_id) VALUES(?,?)").bind(id,r.user.id).run();
      const owner=await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(id).first();
      if(owner){await notify(env,owner.user_id,r.user.id,"like","有人点赞了你的帖子","#feed");await award(env,owner.user_id,1,"收到点赞",`like:${id}:${r.user.id}`);}
    }
    const count=await env.DB.prepare("SELECT COUNT(*) n FROM likes WHERE post_id=?").bind(id).first();
    return json({liked:!found,likes:count.n});
  }
  if(path==="/api/media" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    if(!("MEDIA_BUCKET" in env))return json({error:"图片存储尚未配置，请先绑定 Cloudflare R2"},503);
    const form=await req.formData(), file=form.get("file");
    if(!file || typeof file.arrayBuffer!=="function")return json({error:"请选择图片文件"},400);
    const allowed={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","image/gif":"gif"};
    if(!allowed[file.type])return json({error:"仅支持 JPG、PNG、WEBP、GIF 图片"},415);
    if(file.size<1 || file.size>4*1024*1024)return json({error:"图片大小必须在 4MB 以内"},413);
    const key=`uploads/${r.user.id}/${randomId()}.${allowed[file.type]}`;
    await env.MEDIA_BUCKET.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:file.type,cacheControl:"public, max-age=31536000, immutable"}});
    await env.DB.prepare("INSERT INTO media_assets(id,user_id,object_key,content_type,size_bytes) VALUES(?,?,?,?,?)").bind(randomId(),r.user.id,key,file.type,file.size).run();
    return json({ok:true,url:`/media/${key}`,key});
  }
  if(path==="/api/announcements" && method==="GET"){
    const rows=await env.DB.prepare("SELECT id,title,body,created_at FROM announcements WHERE active=1 ORDER BY created_at DESC LIMIT 10").all();
    return json({announcements:rows.results});
  }
  if(path==="/api/admin/stats" && method==="GET"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const [users,posts,comments]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) n FROM users").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM posts").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM comments").first()
    ]);
    return json({users:users.n,posts:posts.n,comments:comments.n});
  }
  if(path==="/api/admin/users" && method==="GET"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare("SELECT id,username,email,role,status,created_at FROM users ORDER BY created_at DESC LIMIT 200").all();
    return json({users:rows.results});
  }
  const userAdmin=path.match(/^\/api\/admin\/users\/([a-f0-9-]+)$/);
  if(userAdmin && method==="PATCH"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const b=await body(req), status=b.status==="banned"?"banned":"active", role=b.role==="admin"?"admin":"user";
    if(userAdmin[1]===r.user.id && (status==="banned"||role!=="admin"))return json({error:"不能移除自己的管理员权限或封禁自己"},400);
    await env.DB.prepare("UPDATE users SET status=?,role=? WHERE id=?").bind(status,role,userAdmin[1]).run();
    return json({ok:true});
  }
  if(path==="/api/admin/announcements" && method==="POST"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const b=await body(req),title=clean(b.title,100),content=clean(b.body,2000);
    if(!title||!content)return json({error:"标题和内容必填"},400);
    await env.DB.prepare("INSERT INTO announcements(id,title,body) VALUES(?,?,?)").bind(randomId(),title,content).run();
    return json({ok:true});
  }
  const annDelete=path.match(/^\/api\/admin\/announcements\/([a-f0-9-]+)$/);
  if(annDelete && method==="DELETE"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    await env.DB.prepare("DELETE FROM announcements WHERE id=?").bind(annDelete[1]).run(); return json({ok:true});
  }

  // Phase 2: public profiles and social graph
  const publicProfile = path.match(/^\/api\/users\/([a-f0-9-]+)$/);
  if(publicProfile && method==="GET"){
    const u=await env.DB.prepare(`SELECT id,username,bio,avatar,created_at,
      (SELECT COUNT(*) FROM follows WHERE following_id=users.id) followers,
      (SELECT COUNT(*) FROM follows WHERE follower_id=users.id) following,
      (SELECT COUNT(*) FROM posts WHERE user_id=users.id) posts
      FROM users WHERE id=? AND status='active'`).bind(publicProfile[1]).first();
    if(!u)return json({error:"用户不存在"},404);
    const me=await currentUser(req,env);
    let following=false;
    if(me) following=!!(await env.DB.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").bind(me.id,u.id).first());
    return json({user:u,following});
  }
  const followMatch=path.match(/^\/api\/users\/([a-f0-9-]+)\/follow$/);
  if(followMatch && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const target=followMatch[1];
    if(target===r.user.id)return json({error:"不能关注自己"},400);
    const exists=await env.DB.prepare("SELECT id FROM users WHERE id=? AND status='active'").bind(target).first();
    if(!exists)return json({error:"用户不存在"},404);
    const found=await env.DB.prepare("SELECT 1 FROM follows WHERE follower_id=? AND following_id=?").bind(r.user.id,target).first();
    if(found) await env.DB.prepare("DELETE FROM follows WHERE follower_id=? AND following_id=?").bind(r.user.id,target).run();
    else {
      await env.DB.prepare("INSERT INTO follows(follower_id,following_id) VALUES(?,?)").bind(r.user.id,target).run();
      await notify(env,target,r.user.id,"follow","有人开始关注你","#feed");
      await award(env,target,1,"获得关注",`follow:${r.user.id}:${target}`);
    }
    const count=await env.DB.prepare("SELECT COUNT(*) n FROM follows WHERE following_id=?").bind(target).first();
    return json({following:!found,followers:count.n});
  }
  if(path==="/api/me/following" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT u.id,u.username,u.avatar FROM follows f JOIN users u ON u.id=f.following_id
      WHERE f.follower_id=? AND u.status='active' ORDER BY f.created_at DESC LIMIT 200`).bind(r.user.id).all();
    return json({users:rows.results});
  }

  // Bookmarks
  if(path==="/api/me/bookmarks" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT p.id,p.title,p.body,p.created_at,u.username,
      (SELECT COUNT(*) FROM likes l WHERE l.post_id=p.id) likes
      FROM bookmarks b JOIN posts p ON p.id=b.post_id JOIN users u ON u.id=p.user_id
      WHERE b.user_id=? ORDER BY b.created_at DESC LIMIT 100`).bind(r.user.id).all();
    return json({posts:rows.results});
  }
  const bookmarkMatch=path.match(/^\/api\/posts\/([a-f0-9-]+)\/bookmark$/);
  if(bookmarkMatch && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const id=bookmarkMatch[1];
    const exists=await env.DB.prepare("SELECT id FROM posts WHERE id=?").bind(id).first();
    if(!exists)return json({error:"帖子不存在"},404);
    const found=await env.DB.prepare("SELECT 1 FROM bookmarks WHERE user_id=? AND post_id=?").bind(r.user.id,id).first();
    if(found)await env.DB.prepare("DELETE FROM bookmarks WHERE user_id=? AND post_id=?").bind(r.user.id,id).run();
    else await env.DB.prepare("INSERT INTO bookmarks(user_id,post_id) VALUES(?,?)").bind(r.user.id,id).run();
    return json({bookmarked:!found});
  }

  // Post editing: owner or administrator only
  if(postMatch && method==="PATCH"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const post=await env.DB.prepare("SELECT user_id FROM posts WHERE id=?").bind(postMatch[1]).first();
    if(!post)return json({error:"帖子不存在"},404);
    if(post.user_id!==r.user.id && r.user.role!=="admin")return json({error:"无权编辑"},403);
    const b=await body(req), title=clean(b.title,100), content=clean(b.body,5000);
    if(title.length<2||content.length<2)return json({error:"标题和正文至少需要2个字符"},400);
    await env.DB.prepare("UPDATE posts SET title=?,body=?,updated_at=datetime('now') WHERE id=?").bind(title,content,postMatch[1]).run();
    return json({ok:true});
  }

  // Private messages: conversation is visible only to its two participants.
  if(path==="/api/messages" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const other=url.searchParams.get("with");
    if(other){
      const rows=await env.DB.prepare(`SELECT m.id,m.sender_id,m.recipient_id,m.body,m.read_at,m.created_at,
        s.username sender_name,rc.username recipient_name
        FROM messages m JOIN users s ON s.id=m.sender_id JOIN users rc ON rc.id=m.recipient_id
        WHERE (m.sender_id=? AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=?)
        ORDER BY m.created_at ASC LIMIT 200`).bind(r.user.id,other,other,r.user.id).all();
      await env.DB.prepare("UPDATE messages SET read_at=datetime('now') WHERE sender_id=? AND recipient_id=? AND read_at IS NULL").bind(other,r.user.id).run();
      return json({messages:rows.results});
    }
    const rows=await env.DB.prepare(`WITH peers AS (
      SELECT CASE WHEN sender_id=? THEN recipient_id ELSE sender_id END peer_id,
             MAX(created_at) last_at
      FROM messages WHERE sender_id=? OR recipient_id=?
      GROUP BY CASE WHEN sender_id=? THEN recipient_id ELSE sender_id END
    )
    SELECT u.id,u.username,u.avatar,m.body,m.created_at,m.sender_id,
      (SELECT COUNT(*) FROM messages unread WHERE unread.sender_id=u.id AND unread.recipient_id=? AND unread.read_at IS NULL) unread
    FROM peers p JOIN users u ON u.id=p.peer_id
    JOIN messages m ON m.created_at=p.last_at AND
      ((m.sender_id=? AND m.recipient_id=p.peer_id) OR (m.sender_id=p.peer_id AND m.recipient_id=?))
    ORDER BY m.created_at DESC LIMIT 100`).bind(r.user.id,r.user.id,r.user.id,r.user.id,r.user.id,r.user.id,r.user.id).all();
    return json({conversations:rows.results});
  }
  if(path==="/api/messages" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const b=await body(req), recipient=clean(b.recipient_id,64), content=clean(b.body,2000);
    if(!recipient||recipient===r.user.id||content.length<1)return json({error:"收件人或消息内容无效"},400);
    const target=await env.DB.prepare("SELECT id FROM users WHERE id=? AND status='active'").bind(recipient).first();
    if(!target)return json({error:"收件用户不存在"},404);
    const messageId=randomId();
    await env.DB.prepare("INSERT INTO messages(id,sender_id,recipient_id,body) VALUES(?,?,?,?)").bind(messageId,r.user.id,recipient,content).run();
    await notify(env,recipient,r.user.id,"message","你收到一条新私信","#feed");
    return json({ok:true,id:messageId});
  }

  // User-submitted reports. Reports are private and visible to administrators only.
  if(path==="/api/reports" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const b=await body(req), type=["post","comment","user"].includes(b.target_type)?b.target_type:"", target=clean(b.target_id,64), reason=clean(b.reason,500);
    if(!type||!target||reason.length<3)return json({error:"请选择举报对象并填写原因"},400);
    const table=type==="post"?"posts":type==="comment"?"comments":"users";
    const exists=await env.DB.prepare(`SELECT id FROM ${table} WHERE id=?`).bind(target).first();
    if(!exists)return json({error:"举报对象不存在"},404);
    const reportId=randomId();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO reports(id,reporter_id,target_type,target_id,reason) VALUES(?,?,?,?,?)").bind(reportId,r.user.id,type,target,reason),
      env.DB.prepare("INSERT INTO security_audit(id,actor_id,event_type,target_type,target_id,detail) VALUES(?,?,?,?,?,?)").bind(randomId(),r.user.id,"content.report",type,target,`提交举报：${reason.slice(0,120)}`)
    ]);
    return json({ok:true});
  }
  if(path==="/api/admin/reports" && method==="GET"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT rp.*,u.username reporter_name FROM reports rp JOIN users u ON u.id=rp.reporter_id
      ORDER BY CASE rp.status WHEN 'pending' THEN 0 ELSE 1 END, rp.created_at DESC LIMIT 200`).all();
    return json({reports:rows.results});
  }
  const reportAdmin=path.match(/^\/api\/admin\/reports\/([a-f0-9-]+)$/);
  if(reportAdmin && method==="PATCH"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const b=await body(req), status=["reviewed","dismissed","pending"].includes(b.status)?b.status:"reviewed";
    await env.DB.batch([
      env.DB.prepare("UPDATE reports SET status=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=?").bind(status,r.user.id,reportAdmin[1]),
      env.DB.prepare("INSERT INTO security_audit(id,actor_id,event_type,target_type,target_id,detail) VALUES(?,?,?,?,?,?)").bind(randomId(),r.user.id,"report.review","report",reportAdmin[1],`举报处理结果：${status}`)
    ]);
    return json({ok:true});
  }

  // Phase 4: online presence heartbeat (online means seen within 2 minutes).
  if(path==="/api/presence" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    await env.DB.prepare("INSERT INTO user_presence(user_id,last_seen) VALUES(?,datetime('now')) ON CONFLICT(user_id) DO UPDATE SET last_seen=datetime('now')").bind(r.user.id).run();
    return json({ok:true});
  }
  if(path==="/api/users/online" && method==="GET"){
    const rows=await env.DB.prepare(`SELECT u.id,u.username,u.avatar,p.last_seen FROM user_presence p JOIN users u ON u.id=p.user_id
      WHERE u.status='active' AND p.last_seen >= datetime('now','-2 minutes') ORDER BY p.last_seen DESC LIMIT 50`).all();
    return json({users:rows.results});
  }
  // Daily check-in: one award per UTC date, enforced by a unique constraint.
  if(path==="/api/checkin" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const dateRow=await env.DB.prepare("SELECT date('now') day").first();
    const id=randomId();
    try {
      await env.DB.prepare("INSERT INTO daily_checkins(id,user_id,checkin_date,points) VALUES(?,?,?,5)").bind(id,r.user.id,dateRow.day).run();
      await award(env,r.user.id,5,"每日签到",`checkin:${r.user.id}:${dateRow.day}`);
      const ach=await env.DB.prepare("SELECT id,points FROM achievements WHERE code='first_checkin'").first();
      if(ach){const added=await env.DB.prepare("INSERT OR IGNORE INTO user_achievements(user_id,achievement_id) VALUES(?,?)").bind(r.user.id,ach.id).run();if(added.meta?.changes)await award(env,r.user.id,ach.points,"解锁成就：每日访客",`achievement:${ach.id}:${r.user.id}`)}
      return json({ok:true,points:5,message:"签到成功，获得 5 XP"});
    } catch { return json({error:"今天已经签到过了"},409); }
  }
  if(path==="/api/checkin" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const row=await env.DB.prepare("SELECT checkin_date,points,created_at FROM daily_checkins WHERE user_id=? ORDER BY checkin_date DESC LIMIT 1").bind(r.user.id).first();
    const today=await env.DB.prepare("SELECT date('now') day").first();
    const total=await env.DB.prepare("SELECT COUNT(*) n FROM daily_checkins WHERE user_id=?").bind(r.user.id).first();
    return json({checkedIn:row?.checkin_date===today.day,last:row||null,total:total.n});
  }
  if(path==="/api/achievements" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT a.id,a.code,a.title,a.description,a.icon,a.points,ua.unlocked_at
      FROM achievements a LEFT JOIN user_achievements ua ON ua.achievement_id=a.id AND ua.user_id=? ORDER BY a.points,a.title`).bind(r.user.id).all();
    return json({achievements:rows.results});
  }
  if(path==="/api/me/theme" && method==="PATCH"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const b=await body(req), theme=["neon","violet","matrix","sunset"].includes(b.theme)?b.theme:"neon";
    await env.DB.prepare("UPDATE users SET theme=? WHERE id=?").bind(theme,r.user.id).run();
    return json({ok:true,theme});
  }

  // Phase 5: points shop. The ledger is authoritative; inventory uniqueness prevents duplicate buys.
  if(path==="/api/shop" && method==="GET"){
    const rows=await env.DB.prepare("SELECT id,name,description,category,price_points FROM shop_items WHERE active=1 ORDER BY price_points,id").all();
    const u=await currentUser(req,env); let owned=[];
    if(u){const inv=await env.DB.prepare("SELECT item_id FROM user_inventory WHERE user_id=?").bind(u.id).all();owned=inv.results.map(x=>x.item_id)}
    return json({items:rows.results,owned});
  }
  if(path==="/api/shop/purchase" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    if(await rateLimit(req,env,"shop",12,3600))return json({error:"兑换过于频繁，请稍后再试"},429);
    const b=await body(req), itemId=clean(b.item_id,80);
    const item=await env.DB.prepare("SELECT * FROM shop_items WHERE id=? AND active=1").bind(itemId).first();
    if(!item)return json({error:"商品不存在或已下架"},404);
    const owned=await env.DB.prepare("SELECT 1 FROM user_inventory WHERE user_id=? AND item_id=?").bind(r.user.id,itemId).first();
    if(owned)return json({error:"你已经拥有该商品"},409);
    try{
      const results=await env.DB.batch([
        env.DB.prepare(`INSERT INTO user_inventory(id,user_id,item_id)
          SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM user_inventory WHERE user_id=? AND item_id=?)
          AND (SELECT COALESCE(SUM(points),0) FROM points_ledger WHERE user_id=?) >= ?`)
          .bind(randomId(),r.user.id,itemId,r.user.id,itemId,r.user.id,item.price_points),
        env.DB.prepare(`INSERT INTO points_ledger(id,user_id,points,reason,event_key)
          SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM user_inventory WHERE user_id=? AND item_id=?)
          AND NOT EXISTS(SELECT 1 FROM points_ledger WHERE event_key=?)`)
          .bind(randomId(),r.user.id,-item.price_points,`商城兑换：${item.name}`,`shop:${r.user.id}:${itemId}`,r.user.id,itemId,`shop:${r.user.id}:${itemId}`),
        env.DB.prepare("INSERT INTO security_audit(id,actor_id,event_type,target_type,target_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM user_inventory WHERE user_id=? AND item_id=?)")
          .bind(randomId(),r.user.id,"shop.purchase","shop_item",itemId,`兑换商品：${item.name}；消耗 ${item.price_points} XP`,r.user.id,itemId)
      ]);
      if(!results[0]?.meta?.changes){
        const already=await env.DB.prepare("SELECT 1 FROM user_inventory WHERE user_id=? AND item_id=?").bind(r.user.id,itemId).first();
        return already?json({error:"你已经拥有该商品"},409):json({error:"积分不足，继续参与社区活动即可获得积分"},400);
      }
    }catch{return json({error:"兑换未完成，请刷新后查看背包"},409)}
    return json({ok:true,message:`兑换成功：${item.name}`,spent:item.price_points});
  }
  if(path==="/api/me/inventory" && method==="GET"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT i.id,i.purchased_at,s.id item_id,s.name,s.description,s.category,s.payload FROM user_inventory i JOIN shop_items s ON s.id=i.item_id WHERE i.user_id=? ORDER BY i.purchased_at DESC`).bind(r.user.id).all();
    return json({items:rows.results});
  }
  const inventoryUse=path.match(/^\/api\/me\/inventory\/([a-z0-9-]+)\/use$/);
  if(inventoryUse && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const item=await env.DB.prepare("SELECT s.* FROM user_inventory i JOIN shop_items s ON s.id=i.item_id WHERE i.user_id=? AND s.id=?").bind(r.user.id,inventoryUse[1]).first();
    if(!item)return json({error:"背包中没有该商品"},404);
    if(item.category!=="theme" || !["violet","matrix","sunset"].includes(item.payload))return json({error:"该商品暂不支持使用"},400);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET theme=? WHERE id=?").bind(item.payload,r.user.id),
      env.DB.prepare("INSERT INTO security_audit(id,actor_id,event_type,target_type,target_id,detail) VALUES(?,?,?,?,?,?)").bind(randomId(),r.user.id,"shop.use","shop_item",item.id,`启用个人主题：${item.name}`)
    ]);
    return json({ok:true,theme:item.payload,message:`已启用${item.name}`});
  }
  // Community rooms are scheduling/listing records. They do not provide media streaming.
  if(path==="/api/rooms" && method==="GET"){
    const rows=await env.DB.prepare(`SELECT cr.id,cr.owner_id,cr.title,cr.description,cr.room_type,cr.starts_at,cr.status,cr.external_url,cr.created_at,u.username owner_name,(SELECT COUNT(*) FROM room_attendees ra WHERE ra.room_id=cr.id) attendees FROM community_rooms cr JOIN users u ON u.id=cr.owner_id WHERE cr.status!='cancelled' ORDER BY CASE cr.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,cr.starts_at DESC LIMIT 50`).all();
    return json({rooms:rows.results});
  }
  if(path==="/api/rooms" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    if(await rateLimit(req,env,"room-create",5,3600))return json({error:"创建房间过于频繁"},429);
    const b=await body(req),title=clean(b.title,80),description=clean(b.description,500),type=["event","stream","voice"].includes(b.room_type)?b.room_type:"event",starts=clean(b.starts_at,40),external=clean(b.external_url,300);
    if(title.length<3||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}/.test(starts))return json({error:"请填写至少3个字的标题和有效开始时间"},400);
    if(external && !/^https:\/\//i.test(external))return json({error:"外部链接必须使用 HTTPS"},400);
    const id=randomId(); await env.DB.batch([
      env.DB.prepare("INSERT INTO community_rooms(id,owner_id,title,description,room_type,starts_at,external_url) VALUES(?,?,?,?,?,?,?)").bind(id,r.user.id,title,description,type,starts,external),
      env.DB.prepare("INSERT INTO security_audit(id,actor_id,event_type,target_type,target_id,detail) VALUES(?,?,?,?,?,?)").bind(randomId(),r.user.id,"room.create","room",id,`创建${type}房间：${title}`)
    ]); return json({ok:true,id});
  }
  const roomMatch=path.match(/^\/api\/rooms\/([a-f0-9-]+)$/);
  if(roomMatch && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const room=await env.DB.prepare("SELECT * FROM community_rooms WHERE id=?").bind(roomMatch[1]).first(); if(!room)return json({error:"房间不存在"},404);
    const b=await body(req);
    if(b.action==="join"){await env.DB.prepare("INSERT OR IGNORE INTO room_attendees(room_id,user_id) VALUES(?,?)").bind(room.id,r.user.id).run();return json({ok:true,message:"已加入活动"})}
    if(room.owner_id!==r.user.id && r.user.role!=="admin")return json({error:"只有创建者或管理员可以管理房间"},403);
    const status=["scheduled","live","ended","cancelled"].includes(b.status)?b.status:room.status;
    await env.DB.batch([
      env.DB.prepare("UPDATE community_rooms SET status=? WHERE id=?").bind(status,room.id),
      env.DB.prepare("INSERT INTO security_audit(id,actor_id,event_type,target_type,target_id,detail) VALUES(?,?,?,?,?,?)").bind(randomId(),r.user.id,"room.status","room",room.id,`房间状态更新为 ${status}`)
    ]); return json({ok:true,status});
  }
  // Deterministic help: no external AI provider and no user data sent elsewhere.
  if(path==="/api/assistant" && method==="POST"){
    if(await rateLimit(req,env,"assistant",20,3600))return json({error:"提问太频繁，请稍后再试"},429);
    const b=await body(req),q=clean(b.message,500).toLowerCase(); if(q.length<2)return json({reply:"请再多描述一点，我才能帮你定位问题。"});
    let reply="我目前是 CYBER WORLD 基础社区助手，可以回答账号、发帖、积分、商城和活动房间相关问题。你可以换个关键词再问我。";
    if(/注册|账号|登录|密码/.test(q))reply="点击页面右上角「登录 / 注册」。首次注册需要用户名、邮箱和至少10位密码；如果这是全新数据库，首位注册用户会成为管理员。请妥善保管密码。";
    else if(/积分|经验|xp|等级|签到/.test(q))reply="积分可通过发布动态、互动和每日签到获得；每100 XP提升1级。积分商城兑换会扣除积分，兑换记录会保存在背包中。";
    else if(/商城|兑换|背包|主题|徽章/.test(q))reply="进入「积分商城」查看主题与徽章商品。选择兑换后会检查积分余额和是否已拥有；已兑换的物品可在「我的背包」查看。";
    else if(/直播|语音|活动|房间/.test(q))reply="活动中心可以创建活动、直播预约或语音房间条目。当前版本负责预约、报名和状态管理；实际音视频通话需要外部 WebRTC/媒体服务，不会在本版本中伪装成已接通。";
    else if(/举报|安全|垃圾|骚扰/.test(q))reply="遇到违规内容请使用帖子下方「举报」。管理员可在控制台审核举报；系统也对注册、登录等入口设置了频率限制。不要向任何人透露密码或验证码。";
    return json({reply});
  }
  if(path==="/api/admin/audit" && method==="GET"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const rows=await env.DB.prepare(`SELECT a.id,a.event_type,a.target_type,a.target_id,a.detail,a.created_at,u.username actor_name FROM security_audit a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 100`).all();
    return json({logs:rows.results});
  }

  if(path==="/api/admin/overview" && method==="GET"){
    const r=await requireAdmin(req,env); if(r.response)return r.response;
    const [users,active,posts,comments,reports,online,checkins]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) n FROM users").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM users WHERE status='active'").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM posts").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM comments").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM reports WHERE status='pending'").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM user_presence WHERE last_seen >= datetime('now','-2 minutes')").first(),
      env.DB.prepare("SELECT COUNT(*) n FROM daily_checkins WHERE checkin_date=date('now')").first()
    ]);
    return json({users:users.n,activeUsers:active.n,posts:posts.n,comments:comments.n,pendingReports:reports.n,onlineUsers:online.n,todayCheckins:checkins.n});
  }
  // Grant selected starter achievements once the triggering activity is recorded.
  if(path==="/api/achievements/evaluate" && method==="POST"){
    const r=await requireUser(req,env); if(r.response)return r.response;
    const counts=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM posts WHERE user_id=?) posts,(SELECT COUNT(*) FROM comments WHERE user_id=?) comments,(SELECT COUNT(*) FROM follows WHERE follower_id=?) following").bind(r.user.id,r.user.id,r.user.id).first();
    const codes=[]; if(counts.posts>=1)codes.push('first_post');if(counts.comments>=1)codes.push('first_comment');if(counts.posts>=5)codes.push('five_posts');if(counts.following>=5)codes.push('social_butterfly');
    let unlocked=0;
    for(const code of codes){const a=await env.DB.prepare("SELECT id,points,title FROM achievements WHERE code=?").bind(code).first();if(!a)continue;const added=await env.DB.prepare("INSERT OR IGNORE INTO user_achievements(user_id,achievement_id) VALUES(?,?)").bind(r.user.id,a.id).run();if(added.meta?.changes){unlocked++;await award(env,r.user.id,a.points,`解锁成就：${a.title}`,`achievement:${a.id}:${r.user.id}`)}}
    return json({ok:true,unlocked});
  }


  if(path==="/api/search" && method==="GET"){
    const q=clean(new URL(req.url).searchParams.get("q"),80);
    if(q.length<2)return json({error:"请输入至少2个字符"},400);
    const like=`%${q.replace(/[%_\\]/g, ch=>"\\"+ch)}%`;
    const [posts,users,rooms]=await Promise.all([
      env.DB.prepare("SELECT p.id,p.title,substr(p.body,1,220) snippet,p.created_at,p.user_id,u.username FROM posts p JOIN users u ON u.id=p.user_id WHERE p.title LIKE ? ESCAPE '\\' OR p.body LIKE ? ESCAPE '\\' ORDER BY p.created_at DESC LIMIT 10").bind(like,like).all(),
      env.DB.prepare("SELECT id,username,bio FROM users WHERE status='active' AND (username LIKE ? ESCAPE '\\' OR bio LIKE ? ESCAPE '\\') ORDER BY username LIMIT 8").bind(like,like).all(),
      env.DB.prepare("SELECT id,title,description,room_type,starts_at,status FROM community_rooms WHERE status!='cancelled' AND (title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\') ORDER BY starts_at DESC LIMIT 8").bind(like,like).all()
    ]);
    return json({query:q,posts:posts.results,users:users.results,rooms:rooms.results});
  }

  return json({error:"接口不存在"},404);
}

const securityHeaders = {
  "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"strict-origin-when-cross-origin",
  "X-Frame-Options":"DENY",
  "Permissions-Policy":"camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy":"same-origin"
};
const withSecurityHeaders = response => {
  const headers=new Headers(response.headers);
  for(const [key,value] of Object.entries(securityHeaders)) headers.set(key,value);
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
};

export default {
  async fetch(req, env) {
    const url=new URL(req.url);
    let response;
    if(url.pathname==="/robots.txt"){
      response=new Response("User-agent: *\\nAllow: /\\nDisallow: /api/\\nSitemap: "+url.origin+"/sitemap.xml\\n",{headers:{"content-type":"text/plain; charset=utf-8"}});
    } else if(url.pathname==="/sitemap.xml"){
      const xml=`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${url.origin}/</loc></url></urlset>`;
      response=new Response(xml,{headers:{"content-type":"application/xml; charset=utf-8"}});
    } else if(url.pathname.startsWith("/media/")){
      if(!("MEDIA_BUCKET" in env)) response=new Response("Media storage not configured",{status:503});
      else {
        const key=url.pathname.slice("/media/".length);
        if(!key || key.includes("..")) response=new Response("Not found",404);
        else {
          const object=await env.MEDIA_BUCKET.get(key);
          if(!object) response=new Response("Not found",404);
          else { const headers=new Headers(); object.writeHttpMetadata(headers); headers.set("etag",object.httpEtag); response=new Response(object.body,{headers}); }
        }
      }
    } else if(url.pathname.startsWith("/api/")){
      if(req.method!=="GET" && req.headers.get("Origin") && req.headers.get("Origin")!==url.origin) response=json({error:"跨域请求被拒绝"},403);
      else { try { response=await route(req,env); } catch(e) { console.error(e); response=json({error:"服务器暂时无法处理请求"},500); } }
    } else response=await env.ASSETS.fetch(req);
    return withSecurityHeaders(response);
  }
};

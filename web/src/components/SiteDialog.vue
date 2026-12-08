<script setup>
import { computed, reactive, ref } from "vue";
import BaseModal from "./BaseModal.vue";
import Icon from "./Icon.vue";
import { del, post, put } from "../api.js";
import { state, refresh, toast } from "../state.js";
import { GATEWAY_LABEL } from "../format.js";

const props = defineProps({
  site: { type: Object, default: null },
  presetGateway: { type: String, default: "" },
});
const emit = defineEmits(["close", "created"]);

const editing = computed(() => Boolean(props.site));
const form = reactive({
  gateway: props.site?.gateway || props.presetGateway || "auto",
  baseUrl: props.site?.baseUrl || "",
  name: props.site?.name || "",
  loginCheckin: props.site?.info?.loginCheckin === true,
});
const detected = ref(props.site ? { gateway: props.site.gateway, name: props.site.name, info: props.site.info || {} } : null);
const probing = ref(false);
const saving = ref(false);
const error = ref("");

const accountCount = computed(() => (props.site ? state.accounts.filter((a) => a.siteId === props.site.id).length : 0));

const EXAMPLES = {
  sub2api: "https://ai.chatflowsai.com",
  newapi: "https://api.example.com",
  auto: "https://站点地址",
};

async function detect() {
  if (!form.baseUrl.trim() || probing.value) return;
  probing.value = true;
  error.value = "";
  detected.value = null;
  try {
    const result = await post("/api/sites/probe", { gateway: form.gateway, baseUrl: form.baseUrl.trim() });
    detected.value = result;
    form.baseUrl = result.baseUrl;
    if (form.gateway === "auto") form.gateway = result.gateway;
    if (!form.name) form.name = result.name;
    if (result.gateway === "newapi") form.loginCheckin = result.info?.loginCheckin === true;
  } catch (failure) {
    error.value = failure.message;
  } finally {
    probing.value = false;
  }
}

async function save(force = false) {
  if (saving.value) return;
  error.value = "";
  saving.value = true;
  try {
    if (editing.value) {
      await put(`/api/sites/${props.site.id}`, {
        name: form.name, baseUrl: form.baseUrl, reprobe: true,
        ...(form.gateway === "newapi" ? { loginCheckin: form.loginCheckin } : {}),
      });
      toast("站点已更新", "success");
      await refresh();
      emit("close");
      return;
    }
    if (form.gateway === "auto") {
      await detect();
      if (form.gateway === "auto") return;
    }
    const { site } = await post("/api/sites", {
      gateway: form.gateway, baseUrl: form.baseUrl, name: form.name,
      ...(form.gateway === "newapi" ? { loginCheckin: form.loginCheckin } : {}),
      ...(force === true && form.gateway === "newapi" ? { force: true } : {}),
    });
    toast(`已添加站点：${site.name}`, "success");
    await refresh();
    emit("created", site);
  } catch (failure) {
    error.value = failure.message;
  } finally {
    saving.value = false;
  }
}

async function remove() {
  const tip = accountCount.value ? `站点下的 ${accountCount.value} 个账号也会一起删除。` : "";
  if (!window.confirm(`确定删除站点「${props.site.name}」？${tip}`)) return;
  try {
    await del(`/api/sites/${props.site.id}`);
    toast("站点已删除", "success");
    await refresh();
    emit("close");
  } catch (failure) {
    error.value = failure.message;
  }
}
</script>

<template>
  <BaseModal
    :title="editing ? '编辑站点' : '添加站点'"
    :subtitle="editing ? `${GATEWAY_LABEL[site.gateway]} · ${accountCount} 个账号` : '一个站点下可以添加多个账号'"
    @close="emit('close')"
  >
    <div v-if="!editing" class="field">
      <span class="label">网关类型</span>
      <div class="segmented full">
        <button type="button" :class="{ active: form.gateway === 'auto' }" @click="form.gateway = 'auto'; detected = null">
          <Icon name="sparkles" />自动识别
        </button>
        <button type="button" :class="{ active: form.gateway === 'sub2api' }" @click="form.gateway = 'sub2api'; detected = null">
          <span class="gw-badge xs sub2api">S</span>Sub2API
        </button>
        <button type="button" :class="{ active: form.gateway === 'newapi' }" @click="form.gateway = 'newapi'; detected = null">
          <span class="gw-badge xs newapi">N</span>New API
        </button>
      </div>
    </div>

    <div class="field">
      <label for="site-url">站点地址</label>
      <div class="input-row">
        <input
          id="site-url"
          v-model="form.baseUrl"
          class="input"
          inputmode="url"
          spellcheck="false"
          :placeholder="EXAMPLES[form.gateway] || EXAMPLES.auto"
          @keydown.enter.prevent="detect"
          @input="detected = editing ? detected : null"
        />
        <button class="btn" type="button" :disabled="!form.baseUrl.trim() || probing" @click="detect">
          <Icon :name="probing ? 'loader' : 'search'" />检测
        </button>
      </div>
      <span class="hint">填站点首页地址即可，会自动去掉末尾的 /api。</span>
    </div>

    <div v-if="detected" class="detect">
      <span class="gw-badge" :class="detected.gateway">{{ detected.gateway === "sub2api" ? "S" : "N" }}</span>
      <div class="grow">
        <b>{{ detected.name || "未命名站点" }}</b>
        <div class="tags">
          <span class="pill accent">{{ GATEWAY_LABEL[detected.gateway] }}</span>
          <span v-if="detected.info?.turnstile" class="pill warn">开启人机验证</span>
          <span v-if="detected.info?.encryption" class="pill">密码加密登录</span>
          <span v-if="detected.info?.checkin" class="pill ok">支持签到</span>
          <span v-if="detected.info?.checkin?.variant" class="pill accent">签到接口：{{ detected.info.checkin.variant }}</span>
          <span v-if="detected.info?.checkin === null || detected.gateway === 'newapi' && detected.info?.checkinEnabled === false && !detected.info?.loginCheckin" class="pill danger">未发现签到接口</span>
          <span v-if="detected.info?.loginCheckin" class="pill warn">登录即签到</span>
          <span v-if="detected.info?.powEnabled" class="pill warn">工作量证明</span>
          <span v-if="detected.info?.passwordLogin === false" class="pill warn">已关闭密码登录</span>
        </div>
      </div>
      <Icon name="checkCircle" />
    </div>

    <div v-if="form.gateway === 'newapi'" class="field">
      <label class="switch-row">
        <input v-model="form.loginCheckin" type="checkbox" />
        <span class="grow">登录即签到</span>
      </label>
      <span class="hint">该站点不提供标准签到接口，每天重新登录一次即完成签到；状态以当天是否成功登录为准。</span>
    </div>

    <div class="field">
      <label for="site-name">显示名称</label>
      <input id="site-name" v-model="form.name" class="input" maxlength="40" placeholder="检测后自动填写" />
    </div>

    <p v-if="error" class="alert danger"><Icon name="alert" /><span class="grow">{{ error }}</span></p>
    <p v-if="!editing && form.gateway === 'newapi'" class="hint">站点隐藏 /api/status、检测失败时可强制添加。站点能力未验证，登录和签到以实际结果为准。</p>

    <template #footer>
      <button v-if="editing" class="btn danger left" type="button" @click="remove"><Icon name="trash" />删除站点</button>
      <button class="btn" type="button" @click="emit('close')">取消</button>
      <button v-if="!editing && form.gateway === 'newapi'" class="btn" type="button" :disabled="saving || probing || !form.baseUrl.trim()" @click="save(true)">强制添加</button>
      <button class="btn primary" type="button" :disabled="saving || !form.baseUrl.trim()" @click="save()">
        <Icon :name="saving ? 'loader' : 'check'" />{{ editing ? "保存" : "添加站点" }}
      </button>
    </template>
  </BaseModal>
</template>

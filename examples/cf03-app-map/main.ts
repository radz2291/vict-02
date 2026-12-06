import { mount } from 'svelte';
import Inspector from './Inspector.svelte';
import './styles.css';

mount(Inspector, { target: document.getElementById('app')! });
